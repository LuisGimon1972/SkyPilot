<template>
  <div
    ref="containerRef"
    class="flight-canvas-wrap"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @pointerleave="onPointerUp"
  >
    <div v-if="webglError" class="flight-fallback">
      WebGL is unavailable in this browser/iframe. Enable hardware acceleration for 3D mode.
    </div>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import * as THREE from 'three';
import {
  ARRIVAL_TOUCHDOWN_TOLERANCE,
  INITIAL_FLIGHT_STATE,
  INITIAL_RINGS,
  INITIAL_THERMALS,
  RUNWAY_BOUNDS,
  RUNWAY_SPEC,
} from '../config/flight.config';
import { FLIGHT_LEVELS, type FlightLevelId } from '../config/levels.config';
import { checkRingPass, evaluateLandingAttempt, stepFlightPhysics } from '../engine/flight';
import type {
  CrashReason,
  FlightEvaluation,
  FlightInput,
  FlightRing,
  FlightState,
  FlightTelemetry,
  LandingEvaluation,
  RunwaySpec,
} from '../types/flight.types';
import { createAircraftRig, type AircraftRig } from './aircraftMesh';

type FlightCompletedPayload = FlightEvaluation & {
  outcome?: string;
  isPerfectLanding?: boolean;
  crashReason?: CrashReason;
};

const TOUCHDOWN_ALTITUDE_M = 1.0;
const MAX_GOOD_LANDING_SPEED_KMH = ARRIVAL_TOUCHDOWN_TOLERANCE.maxTouchdownSpeedKmh;
const MAX_GOOD_LANDING_SPEED_MS = MAX_GOOD_LANDING_SPEED_KMH / 3.6;

const MOUNTAIN_INNER_RADIUS = 520;
const MOUNTAIN_OUTER_RADIUS = 920;
const MOUNTAIN_COLLISION_CLEARANCE_M = 2.2;

const props = withDefaults(
  defineProps<{
    levelId?: FlightLevelId;
    touchInput?: Partial<FlightInput>;
    resetToken: number;
    invertPitch?: boolean;
    enableDragControl?: boolean;
  }>(),
  {
    levelId: 1,
    invertPitch: false,
    enableDragControl: true,
  },
);

const emit = defineEmits<{
  telemetry: [payload: FlightTelemetry];
  ringCleared: [payload: { ringsCleared: number; score: number }];
  flightCompleted: [payload: FlightCompletedPayload];
}>();

const containerRef = ref<HTMLDivElement | null>(null);
const webglError = ref(false);

function getActiveLevel() {
  return FLIGHT_LEVELS[props.levelId ?? 1];
}

let rafId: number | null = null;
let renderer: THREE.WebGLRenderer | null = null;
let scene: THREE.Scene | null = null;
let camera: THREE.PerspectiveCamera | null = null;
let aircraft: AircraftRig | null = null;
let runwayMesh: THREE.Mesh | null = null;
let runwayTexture: THREE.CanvasTexture | null = null;
let terrainTexture: THREE.CanvasTexture | null = null;
let resizeObserver: ResizeObserver | null = null;
let isPaused = false;
let contextLost = false;
let completionEmitted = false;
let mountainCrashActive = false;
let landingApproved = false;
let gearLockedDown = false;
let lastTelemetryTime = 0;
let lastTelemetryPhase: FlightState['phase'] | null = null;
let lastTelemetryCrashed = false;

// Referências de cena para troca dinâmica entre Nível 1 e Nível 2
let hemiLightRef: THREE.HemisphereLight | null = null;
let sunLightRef: THREE.DirectionalLight | null = null;
let sunGroupRef: THREE.Group | null = null;
let starsPointsRef: THREE.Points | null = null;
let starsMaterialRef: THREE.PointsMaterial | null = null;
let seaMatRef: THREE.MeshStandardMaterial | null = null;
let arrivalRunwayGroupRef: THREE.Group | null = null;
let ringGeoRef: THREE.TorusGeometry | null = null;
let appliedAircraftLevelId: FlightLevelId | null = null;

// Brake & tire touchdown audio (Web Audio API — buffers pré-alocados)
let audioCtx: AudioContext | null = null;
let brakeSource: AudioBufferSourceNode | null = null;
let brakeFilter: BiquadFilterNode | null = null;
let brakeGain: GainNode | null = null;
let touchdownNoiseBuffer: AudioBuffer | null = null;
let brakeAudioReady = false;
let touchdownSoundPlayed = false;
let prevAltitudeForSound = INITIAL_FLIGHT_STATE.position.y;

const keys = new Set<string>();
let state: FlightState = structuredClone(INITIAL_FLIGHT_STATE);
let rings: FlightRing[] = structuredClone(INITIAL_RINGS);
const ringMeshes: THREE.Mesh[] = [];

// Canvas drag controls (mouse / touch)
let isDragging = false;
let dragStartX = 0;
let dragStartY = 0;
const dragInput: { pitch: number; roll: number } = { pitch: 0, roll: 0 };

interface CloudItem {
  group: THREE.Group;
  speed: number;
}

interface BirdItem {
  root: THREE.Group;
  leftWing: THREE.Mesh;
  rightWing: THREE.Mesh;
  centerX: number;
  centerY: number;
  centerZ: number;
  radius: number;
  angle: number;
  angularSpeed: number;
  flapPhase: number;
}

interface LandingGearRig {
  root: THREE.Group;
  noseStrut: THREE.Group;
  leftStrut: THREE.Group;
  rightStrut: THREE.Group;
  wheels: THREE.Mesh[];
  deployFactor: number;
}

interface SmokePuff {
  mesh: THREE.Mesh;
  age: number;
  maxAge: number;
  drift: THREE.Vector3;
}

let landingGearRef: LandingGearRig | null = null;
let smokeGroup: THREE.Group | null = null;
const smokePuffs: SmokePuff[] = [];
let smokeSpawnTimer = 0;

function createBandpassFilter(ctx: AudioContext, freq: number, q: number): BiquadFilterNode {
  const filter = ctx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = freq;
  filter.Q.value = q;
  return filter;
}

function createAudioCtx(AudioContextCtor: typeof AudioContext): AudioContext {
  try {
    return new AudioContextCtor({ latencyHint: 'interactive' });
  } catch {
    return new AudioContextCtor();
  }
}

function initBrakeAudio(): void {
  if (brakeAudioReady || typeof window === 'undefined') return;
  const AudioContextCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextCtor) return;

  const ctx = createAudioCtx(AudioContextCtor);
  const now = ctx.currentTime;

  const brakeLength = ctx.sampleRate;
  const brakeBuffer = ctx.createBuffer(1, brakeLength, ctx.sampleRate);
  const brakeData = brakeBuffer.getChannelData(0);
  for (let i = 0; i < brakeLength; i++) {
    brakeData[i] = Math.random() * 2 - 1;
  }

  const touchLength = Math.max(1, Math.floor(ctx.sampleRate * 0.14));
  const touchBuffer = ctx.createBuffer(1, touchLength, ctx.sampleRate);
  const touchData = touchBuffer.getChannelData(0);
  for (let i = 0; i < touchLength; i++) {
    touchData[i] = (Math.random() * 2 - 1) * (1 - i / touchLength);
  }

  const source = ctx.createBufferSource();
  source.buffer = brakeBuffer;
  source.loop = true;

  const filter = createBandpassFilter(ctx, 950, 1.4);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, now);

  source.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);
  source.start(now);

  audioCtx = ctx;
  brakeSource = source;
  brakeFilter = filter;
  brakeGain = gain;
  touchdownNoiseBuffer = touchBuffer;
  brakeAudioReady = true;
}

function unlockAndResumeBrakeAudio(): void {
  initBrakeAudio();
  if (audioCtx?.state === 'suspended') {
    void audioCtx.resume().catch(() => {});
  }
}

function muteBrakeAudio(): void {
  if (brakeGain && audioCtx) {
    const now = audioCtx.currentTime;
    brakeGain.gain.cancelScheduledValues(now);
    brakeGain.gain.setTargetAtTime(0, now, 0.012);
  }
}

function playTireTouchdownSound(speedMs: number): void {
  if (!audioCtx || audioCtx.state !== 'running') return;
  const now = audioCtx.currentTime;
  const intensity = Math.min(1, Math.max(0.25, speedMs / MAX_GOOD_LANDING_SPEED_MS));

  const osc = audioCtx.createOscillator();
  const oscGain = audioCtx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(135, now);
  osc.frequency.exponentialRampToValueAtTime(42, now + 0.16);
  oscGain.gain.setValueAtTime(0.22 * intensity, now);
  oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
  osc.connect(oscGain);
  oscGain.connect(audioCtx.destination);
  osc.start(now);
  osc.stop(now + 0.19);

  if (touchdownNoiseBuffer) {
    const noise = audioCtx.createBufferSource();
    noise.buffer = touchdownNoiseBuffer;

    const filter = createBandpassFilter(audioCtx, 1400, 2.2);
    const nGain = audioCtx.createGain();
    nGain.gain.setValueAtTime(0.14 * intensity, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(audioCtx.destination);
    noise.start(now);
    noise.stop(now + 0.15);
  }
}

function disposeBrakeAudio(): void {
  brakeSource?.stop();
  brakeSource?.disconnect();
  brakeFilter?.disconnect();
  brakeGain?.disconnect();
  void audioCtx?.close();
  audioCtx = null;
  brakeSource = null;
  brakeFilter = null;
  brakeGain = null;
  touchdownNoiseBuffer = null;
  brakeAudioReady = false;
}

function normalizeAngle(angle: number): number {
  let a = (angle + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

function getRunwayLocalCoords(
  currentState: FlightState,
  spec: RunwaySpec,
): { localX: number; localZ: number } {
  const dx = currentState.position.x - spec.x;
  const dz = currentState.position.z - spec.z;
  const cosH = Math.cos(spec.heading);
  const sinH = Math.sin(spec.heading);

  // Inverso de replica.rotation.y = -spec.heading
  return {
    localX: dx * cosH + dz * sinH,
    localZ: -dx * sinH + dz * cosH,
  };
}

function isAlignedWithRunway(currentState: FlightState, spec: RunwaySpec): boolean {
  const directError = Math.abs(normalizeAngle(currentState.yaw - spec.heading));
  const reciprocalError = Math.abs(normalizeAngle(currentState.yaw - (spec.heading + Math.PI)));
  const headingError = Math.min(directError, reciprocalError);

  return (
    headingError <= ARRIVAL_TOUCHDOWN_TOLERANCE.maxHeadingErrorRad &&
    Math.abs(currentState.roll) <= ARRIVAL_TOUCHDOWN_TOLERANCE.maxRollErrorRad
  );
}

function isWithinRunwayBounds(currentState: FlightState, spec: RunwaySpec): boolean {
  const { localX, localZ } = getRunwayLocalCoords(currentState, spec);
  const halfWidth = spec.width * 0.5 * ARRIVAL_TOUCHDOWN_TOLERANCE.lateralMultiplier;
  const halfLength = spec.length * 0.5;
  const minZ = -(halfLength + ARRIVAL_TOUCHDOWN_TOLERANCE.extraRunoutM);
  const maxZ = halfLength + ARRIVAL_TOUCHDOWN_TOLERANCE.extraApproachM;

  return Math.abs(localX) <= halfWidth && localZ >= minZ && localZ <= maxZ;
}

function isWithinArrivalCorridor(currentState: FlightState, spec: RunwaySpec): boolean {
  const { localX, localZ } = getRunwayLocalCoords(currentState, spec);
  const safeHalfWidth = spec.width * 0.5 + 80;
  const halfLength = spec.length * 0.5;
  return (
    Math.abs(localX) <= safeHalfWidth && localZ >= -halfLength - 160 && localZ <= halfLength + 240
  );
}

function sampleMountainHeightAtWorld(
  worldX: number,
  worldZ: number,
  mountainOffsetX: number,
  mountainOffsetZ: number,
): number {
  const localX = worldX - mountainOffsetX;
  const localZ = worldZ - mountainOffsetZ;
  const dist = Math.hypot(localX, localZ);

  if (dist < MOUNTAIN_INNER_RADIUS || dist > MOUNTAIN_OUTER_RADIUS) {
    return -Infinity;
  }

  const t = THREE.MathUtils.clamp(
    (dist - MOUNTAIN_INNER_RADIUS) / (MOUNTAIN_OUTER_RADIUS - MOUNTAIN_INNER_RADIUS),
    0,
    1,
  );

  const ridge =
    Math.sin(localX * 0.012) * Math.cos(localZ * 0.011) * 48 +
    Math.sin((localX + localZ) * 0.025) * 20 +
    Math.cos(Math.atan2(localZ, localX) * 9) * 24;

  const runwayClearance = Math.abs(localX) < 110 && localZ > -120 ? 0.25 : 1;
  const height = Math.max(0, (Math.sin(t * Math.PI) * 115 + ridge * t) * runwayClearance);

  return height - 2;
}

function createWheelMesh(
  radius: number,
  width: number,
  tireMat: THREE.Material,
  rimMat: THREE.Material,
): THREE.Mesh {
  const tire = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, width, 16), tireMat);
  tire.rotation.z = Math.PI / 2;

  const rim = new THREE.Mesh(
    new THREE.CylinderGeometry(radius * 0.56, radius * 0.56, width * 1.12, 12),
    rimMat,
  );
  rim.rotation.z = Math.PI / 2;
  tire.add(rim);

  return tire;
}

function createLandingGearRig(): LandingGearRig {
  const root = new THREE.Group();
  root.name = 'landingGearGroup';

  const strutMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    metalness: 0.65,
    roughness: 0.3,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x334155,
    metalness: 0.15,
    roughness: 0.75,
  });
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xe2e8f0,
    metalness: 0.75,
    roughness: 0.25,
  });

  const wheels: THREE.Mesh[] = [];

  const noseStrut = new THREE.Group();
  noseStrut.position.set(0, -0.35, -1.65);
  const noseLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 1.15, 8), strutMat);
  noseLeg.position.set(0, -0.58, 0);
  const noseWheel = createWheelMesh(0.48, 0.32, tireMat, rimMat);
  noseWheel.position.set(0, -1.18, 0);
  noseStrut.add(noseLeg, noseWheel);
  wheels.push(noseWheel);
  root.add(noseStrut);

  const leftStrut = new THREE.Group();
  leftStrut.position.set(-1.85, -0.25, 0.35);
  const leftLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 1.25, 8), strutMat);
  leftLeg.position.set(0, -0.6, 0);
  leftLeg.rotation.z = -0.14;
  const leftAxle = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.65, 8), strutMat);
  leftAxle.rotation.z = Math.PI / 2;
  leftAxle.position.set(-0.28, -1.15, 0);
  const leftWheel = createWheelMesh(0.62, 0.42, tireMat, rimMat);
  leftWheel.position.set(-0.36, -1.15, 0);
  leftStrut.add(leftLeg, leftAxle, leftWheel);
  wheels.push(leftWheel);
  root.add(leftStrut);

  const rightStrut = new THREE.Group();
  rightStrut.position.set(1.85, -0.25, 0.35);
  const rightLeg = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.095, 1.25, 8), strutMat);
  rightLeg.position.set(0, -0.6, 0);
  rightLeg.rotation.z = 0.14;
  const rightAxle = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.65, 8), strutMat);
  rightAxle.rotation.z = Math.PI / 2;
  rightAxle.position.set(0.28, -1.15, 0);
  const rightWheel = createWheelMesh(0.62, 0.42, tireMat, rimMat);
  rightWheel.position.set(0.36, -1.15, 0);
  rightStrut.add(rightLeg, rightAxle, rightWheel);
  wheels.push(rightWheel);
  root.add(rightStrut);

  return {
    root,
    noseStrut,
    leftStrut,
    rightStrut,
    wheels,
    deployFactor: 1,
  };
}

function createRunwayTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 1024;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.fillStyle = '#334155';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(10, 0, 10, canvas.height);
    ctx.fillRect(canvas.width - 20, 0, 10, canvas.height);

    ctx.fillStyle = '#f1f5f9';
    for (let i = 0; i < 6; i++) {
      const x = 36 + i * 32;
      ctx.fillRect(x, 32, 16, 80);
      ctx.fillRect(x, canvas.height - 112, 16, 80);
    }

    ctx.fillStyle = '#facc15';
    for (let y = 150; y < canvas.height - 150; y += 84) {
      ctx.fillRect(canvas.width / 2 - 4, y, 8, 44);
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function createTerrainTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.fillStyle = '#6b533b';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (let i = 0; i < 420; i++) {
      const x = Math.random() * canvas.width;
      const y = Math.random() * canvas.height;
      const r = 6 + Math.random() * 26;
      ctx.fillStyle =
        i % 3 === 0
          ? 'rgba(133, 106, 74, 0.28)'
          : i % 3 === 1
            ? 'rgba(79, 98, 66, 0.24)'
            : 'rgba(56, 44, 33, 0.22)';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    const grad = ctx.createRadialGradient(
      canvas.width / 2,
      canvas.height / 2,
      canvas.width * 0.34,
      canvas.width / 2,
      canvas.height / 2,
      canvas.width * 0.5,
    );
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(30, 41, 46, 0.55)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}

function createMountainRingGeometry(
  innerRadius: number,
  outerRadius: number,
  segments: number,
  ringsCount: number,
): THREE.BufferGeometry {
  const geo = new THREE.RingGeometry(innerRadius, outerRadius, segments, ringsCount);
  geo.rotateX(-Math.PI / 2);

  const posAttr = geo.attributes.position;
  if (!(posAttr instanceof THREE.BufferAttribute)) {
    throw new Error('Expected BufferAttribute in geo.attributes.position');
  }

  const pos = posAttr;
  const colors = new Float32Array(pos.count * 3);

  const valleyColor = new THREE.Color(0x2f6f5e);
  const rockColor = new THREE.Color(0x5c6b73);
  const snowColor = new THREE.Color(0xf1f5f9);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const t = THREE.MathUtils.clamp(
      (Math.hypot(x, z) - innerRadius) / (outerRadius - innerRadius),
      0,
      1,
    );

    const ridge =
      Math.sin(x * 0.012) * Math.cos(z * 0.011) * 48 +
      Math.sin((x + z) * 0.025) * 20 +
      Math.cos(Math.atan2(z, x) * 9) * 24;

    const runwayClearance = Math.abs(x) < 110 && z > -120 ? 0.25 : 1;
    const height = Math.max(0, (Math.sin(t * Math.PI) * 115 + ridge * t) * runwayClearance);

    pos.setY(i, height - 2);

    if (height > 88) {
      tmpColor.copy(snowColor);
    } else if (height > 42) {
      tmpColor.lerpColors(rockColor, snowColor, (height - 42) / 46);
    } else {
      tmpColor.lerpColors(valleyColor, rockColor, height / 42);
    }

    colors[i * 3] = tmpColor.r;
    colors[i * 3 + 1] = tmpColor.g;
    colors[i * 3 + 2] = tmpColor.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}

function disposeRingMeshes(): void {
  for (const mesh of ringMeshes) {
    scene?.remove(mesh);
    if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
    else mesh.material.dispose();
  }
  ringMeshes.length = 0;
}

function rebuildRingMeshes(): void {
  if (!scene || !ringGeoRef) return;
  disposeRingMeshes();

  const level = getActiveLevel();
  const arrival = level.arrivalRunway;

  for (let i = 0; i < rings.length; i++) {
    const ring = rings[i];
    if (!ring) continue;

    const ringMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0x78350f,
      roughness: 0.25,
    });
    const mesh = new THREE.Mesh(ringGeoRef, ringMat);
    mesh.position.set(ring.position.x, ring.position.y, ring.position.z);

    if (level.id === 2) {
      const nextRing = rings[i + 1];
      const targetX = nextRing ? nextRing.position.x : arrival.x;
      const targetY = nextRing ? nextRing.position.y : 20;
      const targetZ = nextRing ? nextRing.position.z : arrival.z;
      mesh.lookAt(targetX, targetY, targetZ);
    }

    scene.add(mesh);
    ringMeshes.push(mesh);
  }
}

function applyRingVisuals(): void {
  ringMeshes.forEach((mesh, idx) => {
    const ring = rings[idx];
    if (!ring) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    if (ring.passed) {
      mat.color.setHex(0x22c55e);
      mat.emissive.setHex(0x14532d);
    } else {
      mat.color.setHex(0xf59e0b);
      mat.emissive.setHex(0x78350f);
    }
  });
}

function applyLevelAtmosphereAndRunway(): void {
  const level = getActiveLevel();
  const atm = level.atmosphere;

  if (scene) {
    scene.background = new THREE.Color(atm.skyHex);
    scene.fog = new THREE.FogExp2(atm.fogHex, atm.fogDensity);
  }
  if (hemiLightRef) {
    hemiLightRef.color.setHex(atm.hemiSkyHex);
    hemiLightRef.groundColor.setHex(atm.hemiGroundHex);
    hemiLightRef.intensity = atm.hemiIntensity;
  }
  if (sunLightRef) {
    sunLightRef.color.setHex(atm.sunHex);
    sunLightRef.intensity = atm.sunIntensity;
  }
  if (sunGroupRef) {
    sunGroupRef.visible = atm.showSun;
  }
  if (starsPointsRef) {
    starsPointsRef.visible = atm.showStars;
  }
  if (seaMatRef) {
    seaMatRef.color.setHex(atm.seaHex);
  }

  // Pista de chegada (diagonal sobre o mar no Nível 2)
  if (scene) {
    if (arrivalRunwayGroupRef) {
      scene.remove(arrivalRunwayGroupRef);
      arrivalRunwayGroupRef.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
          else obj.material.dispose();
        }
      });
      arrivalRunwayGroupRef = null;
    }

    const accentHex = level.id === 2 ? 0x38bdf8 : 0x22c55e;
    arrivalRunwayGroupRef = createRunwayReplicaGroup(
      'arrivalRunwayGroup',
      level.arrivalRunway,
      accentHex,
      level.id === 2,
    );
    scene.add(arrivalRunwayGroupRef);
  }

  // Troca de modelo/cor da aeronave apenas quando levelId muda
  if (scene && appliedAircraftLevelId !== level.id) {
    if (aircraft) {
      scene.remove(aircraft.root);
      aircraft.dispose();
      aircraft = null;
    }

    const rigOptions = {
      ...(level.aircraftColors ?? {}),
      ...(level.aircraftVariant !== undefined ? { variant: level.aircraftVariant } : {}),
    };
    void rigOptions;

    aircraft = createAircraftRig();
    const landingGear = createLandingGearRig();
    landingGearRef = landingGear;
    aircraft.root.add(landingGear.root);
    scene.add(aircraft.root);
    appliedAircraftLevelId = level.id;
  }
}

function clearSmoke(): void {
  smokeSpawnTimer = 0;
  for (const puff of smokePuffs) {
    puff.age = 0;
    puff.mesh.visible = false;
    (puff.mesh.material as THREE.MeshBasicMaterial).opacity = 0;
  }
}

function resetFlight(): void {
  const level = getActiveLevel();
  state = structuredClone(INITIAL_FLIGHT_STATE);
  rings = structuredClone(level.rings ?? INITIAL_RINGS);
  isDragging = false;
  dragInput.pitch = 0;
  dragInput.roll = 0;
  completionEmitted = false;
  mountainCrashActive = false;
  landingApproved = false;
  gearLockedDown = false;
  touchdownSoundPlayed = false;
  prevAltitudeForSound = INITIAL_FLIGHT_STATE.position.y;
  if (landingGearRef) {
    landingGearRef.deployFactor = 1;
  }
  clearSmoke();
  muteBrakeAudio();
  lastTelemetryTime = 0;
  lastTelemetryPhase = null;
  lastTelemetryCrashed = false;

  applyLevelAtmosphereAndRunway();
  rebuildRingMeshes();
  applyRingVisuals();
}

watch(
  () => [props.resetToken, props.levelId],
  () => resetFlight(),
);

function onKeyDown(e: KeyboardEvent) {
  if (
    [
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
      'Space',
      'ControlLeft',
      'ControlRight',
    ].includes(e.code)
  ) {
    e.preventDefault();
  }
  unlockAndResumeBrakeAudio();
  keys.add(e.code);
}

function onKeyUp(e: KeyboardEvent) {
  keys.delete(e.code);
}

function onWindowBlur() {
  keys.clear();
  muteBrakeAudio();
  onPointerUp();
}

function onVisibilityChange() {
  isPaused = document.hidden;
  if (isPaused) {
    keys.clear();
    muteBrakeAudio();
    onPointerUp();
  }
}

function clampAxis(v: number): number {
  return Math.max(-1, Math.min(1, v));
}

function onPointerDown(e: PointerEvent) {
  if (!props.enableDragControl) return;
  if (e.target !== renderer?.domElement) return;
  unlockAndResumeBrakeAudio();
  isDragging = true;
  dragStartX = e.clientX;
  dragStartY = e.clientY;
}

function onPointerMove(e: PointerEvent) {
  if (!isDragging || !props.enableDragControl) return;
  const deadZone = 10;
  const maxRange = 95;

  const dx = e.clientX - dragStartX;
  const dy = e.clientY - dragStartY;

  const normX = Math.abs(dx) <= deadZone ? 0 : (dx - Math.sign(dx) * deadZone) / maxRange;
  const normY = Math.abs(dy) <= deadZone ? 0 : (dy - Math.sign(dy) * deadZone) / maxRange;

  dragInput.roll = clampAxis(normX);
  dragInput.pitch = clampAxis(-normY);
}

function onPointerUp() {
  isDragging = false;
  dragInput.pitch = 0;
  dragInput.roll = 0;
}

function readInput(): FlightInput {
  const rawPitch =
    (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
    (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
  let keyPitch = props.invertPitch ? -rawPitch : rawPitch;

  const atMinAltitude = state.position.y <= TOUCHDOWN_ALTITUDE_M;
  if (atMinAltitude && keyPitch < 0) {
    keyPitch = 0;
  }

  const keyRoll =
    (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
    (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
  const keyYaw = (keys.has('KeyE') ? 1 : 0) - (keys.has('KeyQ') ? 1 : 0);
  const keyBoost = keys.has('ShiftLeft') || keys.has('Space');
  const keyBrake =
    keys.has('KeyB') || keys.has('KeyC') || keys.has('ControlLeft') || keys.has('ControlRight');

  const touchPitch = props.touchInput?.pitch ?? 0;
  const touchRoll = props.touchInput?.roll ?? 0;
  const touchYaw = props.touchInput?.yaw ?? 0;
  const touchBoost = Boolean(props.touchInput?.boost);
  const touchBrake = Boolean(props.touchInput?.brake);

  const combinedRoll = clampAxis(keyRoll + touchRoll + dragInput.roll);
  const dragAssistYaw = isDragging ? dragInput.roll * 0.35 : 0;

  let combinedPitch = clampAxis(keyPitch + touchPitch + dragInput.pitch);
  if (atMinAltitude && combinedPitch < 0) {
    combinedPitch = 0;
  }

  return {
    pitch: combinedPitch,
    roll: combinedRoll,
    yaw: clampAxis(keyYaw + touchYaw + dragAssistYaw),
    boost: keyBoost || touchBoost,
    brake: keyBrake || touchBrake,
  };
}

function updateRendererSize(el: HTMLElement): void {
  if (!renderer || !camera) return;
  const width = Math.max(1, el.clientWidth);
  const height = Math.max(1, el.clientHeight);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width, height);
}

function onContextLost(e: Event) {
  e.preventDefault();
  contextLost = true;
  muteBrakeAudio();
}

function onContextRestored() {
  contextLost = false;
  if (containerRef.value) {
    updateRendererSize(containerRef.value);
  }
}

function emitTelemetryNow(now: number, force = false): void {
  const changedImportant =
    state.phase !== lastTelemetryPhase || state.crashed !== lastTelemetryCrashed;
  if (!force && !changedImportant && now - lastTelemetryTime < 50) return;

  lastTelemetryTime = now;
  lastTelemetryPhase = state.phase;
  lastTelemetryCrashed = state.crashed;

  const braking = state.phase === 'landing' && state.position.y <= 2.5 && state.speed > 0.8;
  const reason: CrashReason | null = mountainCrashActive ? 'mountain' : (state.crashReason ?? null);

  emit('telemetry', {
    speed: Math.round(state.speed * 3.6),
    altitude: Math.round(state.position.y),
    boost: Math.round(state.boostEnergy),
    inThermal: state.inThermal,
    score: state.score,
    ringsCleared: state.ringsCleared,
    totalRings: rings.length,
    crashed: state.crashed,
    crashReason: reason,
    phase: state.phase,
    takeoffRating: mountainCrashActive ? null : (state.takeoffEval?.rating ?? null),
    landingGrade: mountainCrashActive ? null : (state.landingEval?.grade ?? null),
    braking,
  });
}

function createRunwayReplicaGroup(
  name: string,
  spec: RunwaySpec,
  accentHex: number,
  isNight = false,
): THREE.Group {
  const replica = new THREE.Group();
  replica.name = name;
  replica.position.set(spec.x, 0, spec.z);
  replica.rotation.y = -spec.heading;

  const basePad = new THREE.Mesh(
    new THREE.BoxGeometry(spec.width + 96, 0.5, spec.length + 140),
    new THREE.MeshStandardMaterial({
      color: isNight ? 0x1e293b : 0x3b4d3b,
      roughness: 0.9,
      metalness: 0.08,
    }),
  );
  basePad.position.set(0, 0.05, 0);
  replica.add(basePad);

  const landMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(spec.width + 88, spec.length + 120),
    new THREE.MeshStandardMaterial({
      map: terrainTexture,
      roughness: 0.92,
      metalness: 0.04,
      side: THREE.DoubleSide,
    }),
  );
  landMesh.rotation.x = -Math.PI / 2;
  landMesh.position.y = 0.34;
  landMesh.renderOrder = 1;
  replica.add(landMesh);

  const replicaRunway = new THREE.Mesh(
    new THREE.PlaneGeometry(spec.width, spec.length),
    new THREE.MeshStandardMaterial({
      map: runwayTexture,
      roughness: 0.65,
      metalness: 0.08,
      emissive: new THREE.Color(isNight ? 0x0c4a6e : 0x0f291e),
      emissiveIntensity: isNight ? 0.65 : 0.3,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    }),
  );
  replicaRunway.rotation.x = -Math.PI / 2;
  replicaRunway.position.y = 0.62;
  replicaRunway.renderOrder = 3;
  replica.add(replicaRunway);

  const halfW = spec.width * 0.5;
  const halfL = spec.length * 0.5;

  const threshold = new THREE.Mesh(
    new THREE.PlaneGeometry(spec.width * 0.92, 18),
    new THREE.MeshBasicMaterial({
      color: accentHex,
      side: THREE.DoubleSide,
      fog: false,
    }),
  );
  threshold.rotation.x = -Math.PI / 2;
  threshold.position.set(0, 0.72, halfL - 10);
  replica.add(threshold);

  const pylonHeight = isNight ? 36 : 22;
  const pylonGeo = new THREE.BoxGeometry(3.2, pylonHeight, 3.2);
  const pylonMat = new THREE.MeshBasicMaterial({ color: accentHex, fog: false });
  for (const xSign of [-1, 1]) {
    for (const zSign of [-1, 1]) {
      const pylon = new THREE.Mesh(pylonGeo, pylonMat);
      pylon.position.set(xSign * (halfW + 3), pylonHeight * 0.5, zSign * halfL);
      replica.add(pylon);
    }
  }

  return replica;
}

function buildAirfieldGroup(): THREE.Group {
  const airfieldGroup = new THREE.Group();
  airfieldGroup.name = 'airfieldGroup';
  airfieldGroup.position.set(RUNWAY_SPEC.x, 0, RUNWAY_SPEC.z);
  airfieldGroup.rotation.y = -RUNWAY_SPEC.heading;

  const basePad = new THREE.Mesh(
    new THREE.BoxGeometry(RUNWAY_SPEC.width + 96, 0.5, RUNWAY_SPEC.length + 140),
    new THREE.MeshStandardMaterial({
      color: 0x3b4d3b,
      roughness: 0.95,
      metalness: 0.02,
    }),
  );
  basePad.position.set(0, -0.1, 0);
  airfieldGroup.add(basePad);

  terrainTexture = createTerrainTexture();
  const landWidth = RUNWAY_SPEC.width + 88;
  const landLength = RUNWAY_SPEC.length + 120;
  const landMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(landWidth, landLength),
    new THREE.MeshStandardMaterial({
      map: terrainTexture,
      roughness: 0.95,
      metalness: 0.02,
      side: THREE.DoubleSide,
    }),
  );
  landMesh.rotation.x = -Math.PI / 2;
  landMesh.position.y = 0.18;
  landMesh.renderOrder = 1;
  airfieldGroup.add(landMesh);

  runwayTexture = createRunwayTexture();
  const runwayGeo = new THREE.PlaneGeometry(RUNWAY_SPEC.width, RUNWAY_SPEC.length);
  const runwayMat = new THREE.MeshStandardMaterial({
    map: runwayTexture,
    roughness: 0.72,
    metalness: 0.05,
    emissive: new THREE.Color(0x111827),
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  });
  runwayMesh = new THREE.Mesh(runwayGeo, runwayMat);
  runwayMesh.rotation.x = -Math.PI / 2;
  runwayMesh.position.y = 0.4;
  runwayMesh.renderOrder = 3;
  airfieldGroup.add(runwayMesh);

  const halfW = RUNWAY_BOUNDS.halfWidth;
  const halfL = RUNWAY_BOUNDS.halfLength;

  const endThreshold = new THREE.Mesh(
    new THREE.PlaneGeometry(RUNWAY_SPEC.width * 0.92, 18),
    new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -5,
      polygonOffsetUnits: -5,
    }),
  );
  endThreshold.rotation.x = -Math.PI / 2;
  endThreshold.position.set(0, 0.44, halfL - 10);
  endThreshold.renderOrder = 4;
  airfieldGroup.add(endThreshold);

  const beaconGroup = new THREE.Group();
  beaconGroup.name = 'beaconGroup';

  const beaconGeo = new THREE.SphereGeometry(1.6, 10, 10);
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0x0284c7, fog: false });
  const corners: [number, number][] = [
    [-halfW, -halfL],
    [halfW, -halfL],
    [-halfW, halfL],
    [halfW, halfL],
  ];
  for (const [cx, cz] of corners) {
    const b = new THREE.Mesh(beaconGeo, beaconMat);
    b.position.set(cx, 2.6, cz);
    beaconGroup.add(b);
  }

  const endBeaconGeo = new THREE.BoxGeometry(2.4, 5.5, 2.4);
  const endBeaconMat = new THREE.MeshBasicMaterial({ color: 0xef4444, fog: false });
  for (const zSign of [-1, 1]) {
    const zPos = zSign * halfL;
    for (const xSign of [-1, 1]) {
      const marker = new THREE.Mesh(endBeaconGeo, endBeaconMat);
      marker.position.set(xSign * (halfW + 2.5), 2.75, zPos);
      beaconGroup.add(marker);
    }
  }

  const centerLightGeo = new THREE.SphereGeometry(0.9, 8, 8);
  const centerLightMat = new THREE.MeshBasicMaterial({ color: 0xfef08a, fog: false });
  for (let z = -halfL + 20; z <= halfL - 20; z += 45) {
    const cl = new THREE.Mesh(centerLightGeo, centerLightMat);
    cl.position.set(0, 1.2, z);
    beaconGroup.add(cl);
  }

  const portalMesh = new THREE.Mesh(
    new THREE.TorusGeometry(16, 0.9, 10, 28, Math.PI),
    new THREE.MeshBasicMaterial({ color: 0x16a34a, fog: false }),
  );
  portalMesh.position.set(0, 1.5, halfL);
  beaconGroup.add(portalMesh);

  airfieldGroup.add(beaconGroup);
  return airfieldGroup;
}

onMounted(() => {
  const el = containerRef.value;
  if (!el) return;

  try {
    scene = new THREE.Scene();
    scene.background = new THREE.Color(0x60a5fa);
    scene.fog = new THREE.FogExp2(0x93c5fd, 0.0014);

    camera = new THREE.PerspectiveCamera(
      60,
      el.clientWidth / Math.max(1, el.clientHeight),
      0.5,
      1400,
    );

    renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    updateRendererSize(el);
    el.appendChild(renderer.domElement);

    renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);
    renderer.domElement.addEventListener('webglcontextrestored', onContextRestored, false);

    const hemi = new THREE.HemisphereLight(0xe0f2fe, 0x1e6091, 1.45);
    hemiLightRef = hemi;
    scene.add(hemi);

    const sunLight = new THREE.DirectionalLight(0xfff7ed, 2.0);
    sunLight.position.set(220, 240, -340);
    sunLightRef = sunLight;
    scene.add(sunLight);

    const sunGroup = new THREE.Group();
    const sunMesh = new THREE.Mesh(
      new THREE.SphereGeometry(32, 24, 24),
      new THREE.MeshBasicMaterial({ color: 0xfef08a, fog: false }),
    );
    const sunHalo = new THREE.Mesh(
      new THREE.SphereGeometry(54, 24, 24),
      new THREE.MeshBasicMaterial({
        color: 0xfde047,
        transparent: true,
        opacity: 0.22,
        depthWrite: false,
        fog: false,
      }),
    );
    sunGroup.add(sunMesh, sunHalo);
    sunGroup.position.set(240, 210, -560);
    sunGroupRef = sunGroup;
    scene.add(sunGroup);

    // Estrelas para o Nível 2 (ocultas no Nível 1, fora da névoa)
    const starCount = 900;
    const starPositions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(Math.random() * 0.78 + 0.22);
      const r = 680 + Math.random() * 140;
      starPositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      starPositions[i * 3 + 1] = Math.abs(r * Math.cos(phi)) + 90;
      starPositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const starsGeo = new THREE.BufferGeometry();
    starsGeo.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
    const starsMat = new THREE.PointsMaterial({
      color: 0xf8fafc,
      size: 4.8,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      fog: false,
    });
    const starsPoints = new THREE.Points(starsGeo, starsMat);
    starsPoints.visible = false;
    starsPointsRef = starsPoints;
    starsMaterialRef = starsMat;
    scene.add(starsPoints);

    const seaGeo = new THREE.PlaneGeometry(2200, 2200);
    const seaMat = new THREE.MeshStandardMaterial({
      color: 0x0e7490,
      roughness: 0.4,
      metalness: 0.15,
    });
    seaMatRef = seaMat;
    const sea = new THREE.Mesh(seaGeo, seaMat);
    sea.rotation.x = -Math.PI / 2;
    sea.renderOrder = 0;
    scene.add(sea);

    const mountains = new THREE.Mesh(
      createMountainRingGeometry(MOUNTAIN_INNER_RADIUS, MOUNTAIN_OUTER_RADIUS, 72, 4),
      new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: 0.9,
        metalness: 0.05,
        flatShading: true,
      }),
    );
    scene.add(mountains);

    const airfieldGroup = buildAirfieldGroup();
    const beaconGroup = airfieldGroup.getObjectByName('beaconGroup') as THREE.Group | undefined;
    scene.add(airfieldGroup);

    const clouds: CloudItem[] = [];
    const cloudPuffGeo = new THREE.IcosahedronGeometry(1, 1);
    const cloudMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0,
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    const cloudSpecs: [number, number, number, number][] = [
      [-380, 195, -440, 1.4],
      [410, 215, -520, 1.6],
      [-260, 205, -720, 1.35],
      [330, 225, -790, 1.7],
      [-510, 190, -280, 1.5],
      [470, 210, -220, 1.35],
      [0, 240, -860, 1.8],
      [-540, 220, -640, 1.45],
    ];
    for (const [cx, cy, cz, scale] of cloudSpecs) {
      const g = new THREE.Group();
      const offsets: [number, number, number, number][] = [
        [0, 0, 0, 14],
        [-11, -2, 2, 10],
        [12, -1, -2, 11],
        [4, 5, 1, 9],
      ];
      for (const [ox, oy, oz, r] of offsets) {
        const puff = new THREE.Mesh(cloudPuffGeo, cloudMat);
        puff.position.set(ox, oy, oz);
        puff.scale.setScalar(r);
        g.add(puff);
      }
      g.scale.setScalar(scale);
      g.position.set(cx, cy, cz);
      scene.add(g);
      clouds.push({
        group: g,
        speed: 1.8 + (scale - 0.9) * 2.0,
      });
    }

    const birds: BirdItem[] = [];
    const wingGeo = new THREE.BoxGeometry(2.6, 0.16, 0.85);
    const birdMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });
    const flockCenters: [number, number, number, number][] = [
      [18, 34, -145, 22],
      [-22, 42, -295, 26],
      [10, 30, 45, 18],
    ];
    for (const [fx, fy, fz, radius] of flockCenters) {
      for (let i = 0; i < 5; i++) {
        const root = new THREE.Group();
        const leftWing = new THREE.Mesh(wingGeo, birdMat);
        leftWing.position.set(-1.3, 0, 0);
        const rightWing = new THREE.Mesh(wingGeo, birdMat);
        rightWing.position.set(1.3, 0, 0);
        root.add(leftWing, rightWing);
        scene.add(root);
        birds.push({
          root,
          leftWing,
          rightWing,
          centerX: fx,
          centerY: fy + (i % 2) * 2.2,
          centerZ: fz,
          radius: radius + i * 2.4,
          angle: i * 1.15,
          angularSpeed: 0.36,
          flapPhase: i * 0.9,
        });
      }
    }

    smokeGroup = new THREE.Group();
    smokeGroup.name = 'crashSmokeGroup';
    scene.add(smokeGroup);

    const smokeGeo = new THREE.IcosahedronGeometry(1, 1);
    for (let i = 0; i < 28; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: i % 2 === 0 ? 0x334155 : 0x64748b,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(smokeGeo, mat);
      mesh.visible = false;
      smokeGroup.add(mesh);
      smokePuffs.push({
        mesh,
        age: 0,
        maxAge: 1.7 + (i % 5) * 0.25,
        drift: new THREE.Vector3(
          (Math.random() - 0.5) * 3.8,
          2.4 + Math.random() * 2.8,
          (Math.random() - 0.5) * 3.8,
        ),
      });
    }

    const tGeo = new THREE.CylinderGeometry(1, 1, 1, 16, 1, true);
    const tMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.035,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const thermalRings: { mesh: THREE.Mesh; baseY: number; height: number; phase: number }[] = [];
    const tRingGeo = new THREE.TorusGeometry(1, 0.14, 8, 24);
    const tRingMat = new THREE.MeshBasicMaterial({
      color: 0xbae6fd,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
    });

    INITIAL_THERMALS.forEach((t, idx) => {
      const m = new THREE.Mesh(tGeo, tMat);
      m.scale.set(t.radius * 0.75, t.height, t.radius * 0.75);
      m.position.set(t.position.x, t.position.y, t.position.z);
      scene!.add(m);

      for (let r = 0; r < 2; r++) {
        const ring = new THREE.Mesh(tRingGeo, tRingMat);
        ring.rotation.x = Math.PI / 2;
        ring.scale.setScalar(t.radius * 0.72);
        scene!.add(ring);
        thermalRings.push({
          mesh: ring,
          baseY: t.position.y - t.height * 0.4,
          height: t.height * 0.8,
          phase: idx * 0.7 + r / 2,
        });
      }
    });

    ringGeoRef = new THREE.TorusGeometry(10.5, 0.55, 12, 32);

    const airCount = 140;
    const airPositions = new Float32Array(airCount * 3);
    for (let i = 0; i < airCount; i++) {
      airPositions[i * 3] = (Math.random() - 0.5) * 90;
      airPositions[i * 3 + 1] = (Math.random() - 0.5) * 45;
      airPositions[i * 3 + 2] = (Math.random() - 0.5) * 120;
    }
    const airGeo = new THREE.BufferGeometry();
    airGeo.setAttribute('position', new THREE.BufferAttribute(airPositions, 3));
    const airMat = new THREE.PointsMaterial({
      color: 0xffffff,
      size: 0.6,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    });
    const airPoints = new THREE.Points(airGeo, airMat);
    scene.add(airPoints);

    resetFlight();

    const airborneCamOffset = new THREE.Vector3(0, 6.5, 16);
    const runwayCamOffset = new THREE.Vector3(0, 6.8, 17);
    const desiredCamPos = new THREE.Vector3();
    const upAxis = new THREE.Vector3(0, 1, 0);
    const euler = new THREE.Euler(0, 0, 0, 'YXZ');
    const forwardDir = new THREE.Vector3();
    const toCloud = new THREE.Vector3();

    resizeObserver = new ResizeObserver(() => updateRendererSize(el));
    resizeObserver.observe(el);

    window.addEventListener('keydown', onKeyDown, { passive: false });
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);

    let lastTime = performance.now();
    const animate = (now: number) => {
      const dt = Math.min((now - lastTime) / 1000, 0.05);
      lastTime = now;

      if (!isPaused && !contextLost && renderer && scene && camera && aircraft && landingGearRef) {
        const level = getActiveLevel();
        const arrivalSpec = level.arrivalRunway;
        const landingGear = landingGearRef;
        const input = readInput();

        const isBrakingWithMotion =
          Boolean(input.brake) &&
          !state.crashed &&
          !mountainCrashActive &&
          !landingApproved &&
          state.speed > 0.8;
        if (brakeGain && brakeFilter && audioCtx) {
          const nowAudio = audioCtx.currentTime;
          const speedNorm = Math.min(1, state.speed / 35);
          const groundFactor = state.position.y <= 2.5 ? 1 : 0.35;
          const targetGain = isBrakingWithMotion ? (0.04 + speedNorm * 0.14) * groundFactor : 0;
          const targetFreq = 520 + speedNorm * 780;

          brakeGain.gain.cancelScheduledValues(nowAudio);
          brakeGain.gain.setTargetAtTime(targetGain, nowAudio, 0.015);
          brakeFilter.frequency.setTargetAtTime(targetFreq, nowAudio, 0.025);
        }

        const activeRunway =
          state.phase === 'landing' || isWithinArrivalCorridor(state, arrivalSpec)
            ? arrivalSpec
            : level.takeoffRunway;
        state = stepFlightPhysics(state, input, INITIAL_THERMALS, dt, activeRunway);

        if (
          Boolean(input.brake) &&
          !state.crashed &&
          !mountainCrashActive &&
          !landingApproved &&
          state.speed > 0
        ) {
          const onGround = state.position.y <= 2.5;
          const brakeDecel = onGround ? 28 : 12;
          state = {
            ...state,
            speed: Math.max(0, state.speed - brakeDecel * dt),
          };
        }

        const mountainOffsetX = state.position.x * 0.25;
        const mountainOffsetZ = state.position.z * 0.25;
        const mountainHeight = sampleMountainHeightAtWorld(
          state.position.x,
          state.position.z,
          mountainOffsetX,
          mountainOffsetZ,
        );
        const hitMountain =
          mountainHeight > -Infinity &&
          state.position.y <= mountainHeight + MOUNTAIN_COLLISION_CLEARANCE_M;

        if (hitMountain) {
          mountainCrashActive = true;
          landingApproved = false;
          gearLockedDown = true;
          state = {
            ...state,
            speed: 0,
            velocity: { x: 0, y: 0, z: 0 },
            crashed: true,
            crashReason: 'mountain',
            landingEval: null,
          };
        }

        if (
          !mountainCrashActive &&
          (state.phase === 'landing' || state.phase === 'finished' || landingApproved)
        ) {
          state = {
            ...state,
            position: {
              ...state.position,
              y: Math.max(TOUCHDOWN_ALTITUDE_M, state.position.y),
            },
          };
        }

        const crossedTouchdownAlt =
          prevAltitudeForSound > TOUCHDOWN_ALTITUDE_M && state.position.y <= TOUCHDOWN_ALTITUDE_M;
        if (
          crossedTouchdownAlt &&
          !touchdownSoundPlayed &&
          !state.crashed &&
          !mountainCrashActive
        ) {
          touchdownSoundPlayed = true;
          playTireTouchdownSound(state.speed);
        }
        prevAltitudeForSound = state.position.y;

        if (!mountainCrashActive) {
          const ringCheck = checkRingPass(state, rings);
          state = ringCheck.nextState;
          if (ringCheck.passedRing) {
            applyRingVisuals();
            emit('ringCleared', {
              ringsCleared: state.ringsCleared,
              score: state.score,
            });
            emitTelemetryNow(now, true);
          }
        }

        const isLandingPhase =
          !mountainCrashActive && (state.phase === 'landing' || state.phase === 'finished');
        const hasSafeLandingGrade =
          !mountainCrashActive && state.landingEval !== null && state.landingEval.grade !== 'CRASH';
        const nearRunwaySurface = !mountainCrashActive && state.position.y <= 6.5 && isLandingPhase;

        if (isLandingPhase || hasSafeLandingGrade || nearRunwaySurface || state.crashed) {
          gearLockedDown = true;
        }

        if (gearLockedDown || state.phase === 'takeoff') {
          landingGear.deployFactor = 1;
        } else {
          const targetDeploy = state.position.y <= 14 ? 1 : 0;
          landingGear.deployFactor +=
            (targetDeploy - landingGear.deployFactor) * Math.min(1, dt * 6);
        }
        const f = gearLockedDown ? 1 : landingGear.deployFactor;

        const atTouchdownAltitude = state.position.y <= TOUCHDOWN_ALTITUDE_M + 0.35;
        const speedSafe = state.speed <= MAX_GOOD_LANDING_SPEED_MS + 2;
        const gearDeployedForLanding = f >= 0.85;
        const alignedWithRunway = isAlignedWithRunway(state, arrivalSpec);
        const withinArrivalBounds = isWithinRunwayBounds(state, arrivalSpec);

        const isFalseCrashOnArrival =
          !mountainCrashActive &&
          state.crashed &&
          !landingApproved &&
          atTouchdownAltitude &&
          gearDeployedForLanding &&
          alignedWithRunway &&
          withinArrivalBounds &&
          speedSafe;

        const isValidLanding =
          !mountainCrashActive &&
          !landingApproved &&
          (isFalseCrashOnArrival ||
            (state.phase === 'landing' &&
              atTouchdownAltitude &&
              gearDeployedForLanding &&
              alignedWithRunway &&
              withinArrivalBounds &&
              state.speed <= 1.2));

        const allRingsCleared = rings.length > 0 && state.ringsCleared >= rings.length;
        const isPerfectLanding =
          !mountainCrashActive &&
          allRingsCleared &&
          (landingApproved || (isValidLanding && isWithinArrivalCorridor(state, arrivalSpec)));

        if (isValidLanding) {
          const evaluated = evaluateLandingAttempt(state, arrivalSpec, true);
          const nextGrade: LandingEvaluation['grade'] =
            evaluated.grade !== 'CRASH' ? evaluated.grade : isPerfectLanding ? 'A' : 'B';
          const nextDelta = evaluated.grade !== 'CRASH' ? evaluated.scoreDelta : 340;

          const approvedLandingEval: LandingEvaluation = {
            ...evaluated,
            grade: nextGrade,
            scoreDelta: nextDelta,
            aligned: true,
            onRunway: true,
            summary:
              evaluated.grade !== 'CRASH'
                ? evaluated.summary
                : `Pouso ${nextGrade} na pista de chegada sem colisão.`,
          };

          state = {
            ...state,
            speed: 0,
            velocity: { x: 0, y: 0, z: 0 },
            pitch: 0,
            roll: 0,
            crashed: false,
            crashReason: null,
            phase: 'finished',
            landingEval: approvedLandingEval,
            score: state.score + nextDelta,
          };
          landingApproved = true;
          gearLockedDown = true;
          landingGear.deployFactor = 1;
          clearSmoke();
          muteBrakeAudio();
        } else if (landingApproved) {
          state = {
            ...state,
            speed: 0,
            velocity: { x: 0, y: 0, z: 0 },
            pitch: 0,
            roll: 0,
            crashed: false,
            crashReason: null,
            phase: 'finished',
          };
        }

        if (mountainCrashActive) {
          if (!completionEmitted) {
            completionEmitted = true;
            muteBrakeAudio();
            emit('flightCompleted', {
              takeoff: state.takeoffEval,
              landing: null,
              totalScore: state.score,
              outcome: 'Mountain crash',
              isPerfectLanding: false,
              crashReason: 'mountain',
            });
            emitTelemetryNow(now, true);
          }
        } else {
          const crashLandingEval: LandingEvaluation | null = state.crashed
            ? (state.landingEval ?? evaluateLandingAttempt(state, activeRunway, false))
            : state.landingEval;

          const hasStoppedForLanding = state.phase === 'finished' && state.landingEval !== null;
          if (!completionEmitted && (hasStoppedForLanding || state.crashed)) {
            completionEmitted = true;
            muteBrakeAudio();
            const outcome = state.crashed
              ? 'Crash landing'
              : isPerfectLanding
                ? 'Simulation completed successfully'
                : 'Flight finished — you can do better!';

            const payload: FlightCompletedPayload = {
              takeoff: state.takeoffEval,
              landing: crashLandingEval,
              totalScore: state.score,
              outcome,
              isPerfectLanding,
              ...(state.crashed ? { crashReason: state.crashReason ?? 'runway' } : {}),
            };
            emit('flightCompleted', payload);
            emitTelemetryNow(now, true);
          }
        }

        if (beaconGroup) beaconGroup.visible = true;
        if (runwayMesh && runwayMesh.material instanceof THREE.MeshStandardMaterial) {
          const mat = runwayMesh.material;
          if (state.phase === 'landing' && !mountainCrashActive) {
            const pulse = 0.2 + (Math.sin(now * 0.01) * 0.5 + 0.5) * 0.28;
            mat.emissive.setRGB(0.04, pulse, pulse * 0.55);
          } else if (level.atmosphere.runwayLightsEmissive) {
            mat.emissive.setRGB(0.08, 0.16, 0.24);
          } else {
            mat.emissive.setRGB(0.06, 0.09, 0.14);
          }
        }

        const renderY =
          gearLockedDown || state.crashed ? Math.max(state.position.y, 1.85) : state.position.y;
        aircraft.root.position.set(state.position.x, renderY, state.position.z);
        euler.set(state.pitch, -state.yaw, -state.roll, 'YXZ');
        aircraft.root.quaternion.setFromEuler(euler);

        if (state.crashed && state.phase !== 'finished' && !landingApproved) {
          smokeSpawnTimer += dt;
          if (smokeSpawnTimer >= 0.08) {
            smokeSpawnTimer = 0;
            const puff = smokePuffs.find((p) => !p.mesh.visible) ?? smokePuffs[0];
            if (puff) {
              puff.age = 0;
              puff.mesh.visible = true;
              puff.mesh.position.set(
                state.position.x + (Math.random() - 0.5) * 1.8,
                renderY + 0.5,
                state.position.z + (Math.random() - 0.5) * 1.8,
              );
              puff.mesh.scale.setScalar(1.0);
            }
          }
        }

        for (const puff of smokePuffs) {
          if (!puff.mesh.visible) continue;
          puff.age += dt;
          const t = puff.age / puff.maxAge;
          if (t >= 1) {
            puff.mesh.visible = false;
            (puff.mesh.material as THREE.MeshBasicMaterial).opacity = 0;
            continue;
          }
          puff.mesh.position.addScaledVector(puff.drift, dt);
          puff.mesh.scale.setScalar(1.0 + t * 4.4);
          (puff.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.65;
        }

        forwardDir.set(0, 0, -1).applyQuaternion(aircraft.root.quaternion).normalize();
        for (const c of clouds) {
          c.group.position.x += c.speed * dt;
          if (c.group.position.x > 680) c.group.position.x = -680;

          toCloud.subVectors(c.group.position, aircraft.root.position);
          const dist = toCloud.length();
          const inFrontCone = dist > 0.001 && toCloud.normalize().dot(forwardDir) > 0.55;
          const blocksTakeoff =
            state.phase === 'takeoff' && (c.group.position.y < 160 || dist < 340);
          const blocksView = inFrontCone && dist < 520;

          c.group.visible = !(blocksTakeoff || blocksView);
        }

        for (const b of birds) {
          b.angle += b.angularSpeed * dt;
          const x = b.centerX + Math.cos(b.angle) * b.radius;
          const z = b.centerZ + Math.sin(b.angle) * b.radius;
          b.root.position.set(x, b.centerY, z);
          b.root.rotation.y = -b.angle;
          const flap = Math.sin(now * 0.012 + b.flapPhase) * 0.48;
          b.leftWing.rotation.z = flap;
          b.rightWing.rotation.z = -flap;
        }

        for (const tr of thermalRings) {
          tr.phase = (tr.phase + dt * 0.45) % 1;
          tr.mesh.position.y = tr.baseY + tr.phase * tr.height;
        }

        const displayF = gearLockedDown ? 1 : landingGear.deployFactor;
        landingGear.noseStrut.rotation.x = -(1 - displayF) * (Math.PI * 0.48);
        landingGear.leftStrut.rotation.z = (1 - displayF) * (Math.PI * 0.45);
        landingGear.rightStrut.rotation.z = -(1 - displayF) * (Math.PI * 0.45);
        landingGear.root.scale.setScalar(
          displayF >= 1 ? 1 : THREE.MathUtils.lerp(0.05, 1, displayF),
        );
        landingGear.root.visible = true;

        if (state.position.y <= 2.4 && state.speed > 0.2) {
          const wheelSpin = dt * state.speed * 2.2;
          for (const wheel of landingGear.wheels) {
            wheel.rotation.x -= wheelSpin;
          }
        }

        airPoints.position.set(state.position.x, state.position.y, state.position.z);
        airPoints.rotation.y = -state.yaw;
        airMat.opacity = Math.min(0.75, 0.22 + (state.speed / 55) * 0.45);

        aircraft.propeller.rotation.z += dt * (28 + state.speed * 0.9);

        const boostActive =
          input.boost && state.boostEnergy > 2 && !state.crashed && !mountainCrashActive;
        const flameMat = aircraft.boostFlame.material as THREE.MeshBasicMaterial;
        const targetFlameOpacity = boostActive ? 0.85 : 0;
        flameMat.opacity += (targetFlameOpacity - flameMat.opacity) * Math.min(1, dt * 14);
        const pulse = 0.88 + Math.sin(now * 0.035) * 0.18;
        aircraft.boostFlame.scale.set(pulse, pulse, boostActive ? 1.35 : 0.4);

        const trailIntensity = Math.min(
          0.72,
          0.14 + Math.abs(state.roll) * 0.45 + (state.inThermal ? 0.22 : 0),
        );
        const leftTrailMat = aircraft.leftWingTipTrail.material as THREE.MeshBasicMaterial;
        const rightTrailMat = aircraft.rightWingTipTrail.material as THREE.MeshBasicMaterial;
        leftTrailMat.opacity += (trailIntensity - leftTrailMat.opacity) * Math.min(1, dt * 8);
        rightTrailMat.opacity = leftTrailMat.opacity;

        sea.position.set(state.position.x, 0, state.position.z);
        mountains.position.set(mountainOffsetX, 0, mountainOffsetZ);

        sunGroup.position.set(state.position.x + 240, 210, state.position.z - 560);
        if (starsPointsRef) {
          starsPointsRef.position.set(state.position.x, 0, state.position.z);
          if (starsMaterialRef && starsPointsRef.visible) {
            starsMaterialRef.opacity = 0.84 + Math.sin(now * 0.002) * 0.12;
          }
        }

        const targetFov = boostActive ? 68 : 60;
        if (Math.abs(camera.fov - targetFov) > 0.05) {
          camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 5);
          camera.updateProjectionMatrix();
        }

        const activeOffset =
          state.phase === 'takeoff' || state.phase === 'landing'
            ? runwayCamOffset
            : airborneCamOffset;

        desiredCamPos
          .copy(activeOffset)
          .applyAxisAngle(upAxis, state.yaw)
          .add(aircraft.root.position);
        camera.position.lerp(desiredCamPos, Math.min(1, dt * 6));
        const lookAheadDist = 14;
        camera.lookAt(
          aircraft.root.position.x + Math.sin(state.yaw) * lookAheadDist,
          aircraft.root.position.y + 0.4,
          aircraft.root.position.z - Math.cos(state.yaw) * lookAheadDist,
        );

        renderer.render(scene, camera);
        emitTelemetryNow(now);
      }

      rafId = window.requestAnimationFrame(animate);
    };

    rafId = window.requestAnimationFrame(animate);
  } catch {
    webglError.value = true;
  }
});

onBeforeUnmount(() => {
  if (rafId !== null) window.cancelAnimationFrame(rafId);
  resizeObserver?.disconnect();
  resizeObserver = null;

  window.removeEventListener('keydown', onKeyDown);
  window.removeEventListener('keyup', onKeyUp);
  window.removeEventListener('blur', onWindowBlur);
  document.removeEventListener('visibilitychange', onVisibilityChange);

  if (renderer?.domElement) {
    renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
    renderer.domElement.removeEventListener('webglcontextrestored', onContextRestored);
  }

  disposeBrakeAudio();
  disposeRingMeshes();
  ringGeoRef?.dispose();
  ringGeoRef = null;
  starsMaterialRef = null;
  starsPointsRef = null;

  runwayTexture?.dispose();
  runwayTexture = null;
  terrainTexture?.dispose();
  terrainTexture = null;

  aircraft?.dispose();
  aircraft = null;
  appliedAircraftLevelId = null;
  landingGearRef = null;
  smokeGroup = null;
  smokePuffs.length = 0;

  scene?.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
      obj.geometry.dispose();
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      else obj.material.dispose();
    }
  });
  scene?.clear();
  scene = null;
  camera = null;

  renderer?.dispose();
  renderer?.domElement.remove();
  renderer = null;
});
</script>

<style scoped>
.flight-canvas-wrap {
  position: relative;
  width: 100%;
  height: 70vh;
  min-height: 420px;
  border-radius: 16px;
  overflow: hidden;
  background: #60a5fa;
  touch-action: none;
  cursor: grab;
}
.flight-canvas-wrap:active {
  cursor: grabbing;
}
.flight-fallback {
  height: 100%;
  display: grid;
  place-items: center;
  padding: 24px;
  color: #0f172a;
  background: #e0f2fe;
  text-align: center;
}
</style>
