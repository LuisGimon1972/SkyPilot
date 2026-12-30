import type {
  FlightInput,
  FlightRing,
  FlightState,
  LandingEvaluation,
  RunwaySpec,
  ThermalZone,
} from '../types/flight.types';
import { ARRIVAL_TOUCHDOWN_TOLERANCE } from '../config/flight.config';

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function normalizeAngle(angle: number): number {
  let a = (angle + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

function getRunwayLocalCoords(
  x: number,
  z: number,
  runway: RunwaySpec,
): { localX: number; localZ: number } {
  const dx = x - runway.x;
  const dz = z - runway.z;
  const cosH = Math.cos(runway.heading);
  const sinH = Math.sin(runway.heading);

  return {
    localX: dx * cosH - dz * sinH,
    localZ: dx * sinH + dz * cosH,
  };
}

function isOnRunway(
  x: number,
  z: number,
  yaw: number,
  roll: number,
  runway?: RunwaySpec,
  forTouchdown = false,
): boolean {
  if (!runway) return false;

  const { localX, localZ } = getRunwayLocalCoords(x, z, runway);
  const widthFactor = forTouchdown ? ARRIVAL_TOUCHDOWN_TOLERANCE.lateralMultiplier : 0.85;
  const halfLength = runway.length * 0.5;
  const minZ = forTouchdown
    ? -(halfLength + ARRIVAL_TOUCHDOWN_TOLERANCE.extraRunoutM)
    : -halfLength * 0.85;
  const maxZ = forTouchdown
    ? halfLength + ARRIVAL_TOUCHDOWN_TOLERANCE.extraApproachM
    : halfLength * 0.85;

  const withinBounds =
    Math.abs(localX) <= runway.width * 0.5 * widthFactor && localZ >= minZ && localZ <= maxZ;

  const directErr = Math.abs(normalizeAngle(yaw - runway.heading));
  const recipErr = Math.abs(normalizeAngle(yaw - (runway.heading + Math.PI)));
  const maxHeading = forTouchdown
    ? ARRIVAL_TOUCHDOWN_TOLERANCE.maxHeadingErrorRad
    : (25 * Math.PI) / 180;
  const maxRoll = forTouchdown ? ARRIVAL_TOUCHDOWN_TOLERANCE.maxRollErrorRad : (22 * Math.PI) / 180;

  return Math.min(directErr, recipErr) <= maxHeading && Math.abs(roll) <= maxRoll && withinBounds;
}

export function evaluateLandingAttempt(
  state: FlightState,
  runway?: RunwaySpec,
  ignorePriorCrash = false,
): LandingEvaluation {
  const runwaySafe = isOnRunway(
    state.position.x,
    state.position.z,
    state.yaw,
    state.roll,
    runway,
    true,
  );
  const maxSpeedMs = ARRIVAL_TOUCHDOWN_TOLERANCE.maxTouchdownSpeedKmh / 3.6;
  const hardImpact =
    state.velocity.y < -ARRIVAL_TOUCHDOWN_TOLERANCE.maxSinkRateMs || state.speed > maxSpeedMs;

  if ((!ignorePriorCrash && state.crashed) || !runwaySafe || hardImpact) {
    return {
      grade: 'CRASH',
      scoreDelta: 0,
      verticalSpeed: state.velocity.y,
      touchdownSpeed: state.speed,
      aligned: runwaySafe,
      onRunway: runwaySafe,
      summary: 'Colisão durante o voo ou pouso.',
    };
  }

  const grade = state.speed <= 19.5 ? 'A' : 'B';
  return {
    grade,
    scoreDelta: grade === 'A' ? 420 : 340,
    verticalSpeed: state.velocity.y,
    touchdownSpeed: state.speed,
    aligned: true,
    onRunway: true,
    summary: 'Toque na pista dentro dos limites.',
  };
}

export function stepFlightPhysics(
  state: FlightState,
  input: FlightInput,
  thermals: ThermalZone[],
  dt: number,
  runway?: RunwaySpec,
): FlightState {
  if (state.crashed || state.phase === 'finished') return state;

  const safeDt = Math.min(dt, 0.05);
  const turnSpeed = 2.4;

  // Roll lógico: -1 = esquerda, +1 = direita
  const rollCmd = Math.abs(input.roll) > 0.05 ? clamp(input.roll, -1, 1) : 0;
  const pitchCmd = Math.abs(input.pitch) > 0.05 ? clamp(input.pitch, -1, 1) : 0;
  const yawCmd = Math.abs(input.yaw) > 0.05 ? clamp(input.yaw, -1, 1) : 0;

  const targetRoll = rollCmd * 0.85;
  const targetPitch = pitchCmd * 0.65;

  const roll = lerp(state.roll, targetRoll, safeDt * (rollCmd !== 0 ? 8 : 4.5));
  const pitch = lerp(state.pitch, targetPitch, safeDt * (pitchCmd !== 0 ? 6.5 : 4));

  // Curva coordenada: direita (roll > 0) aumenta yaw; esquerda (roll < 0) diminui yaw
  const bankTurn = roll * 1.35;
  const yaw = state.yaw + (yawCmd * turnSpeed + bankTurn) * safeDt;

  const wantsBoost = input.boost && state.boostEnergy > 2 && !input.brake;
  const boostEnergy = wantsBoost
    ? Math.max(0, state.boostEnergy - 28 * safeDt)
    : Math.min(100, state.boostEnergy + 12 * safeDt);

  const baseSpeed = wantsBoost ? 46 : 28;
  let speed = lerp(state.speed, baseSpeed, safeDt * 3.5);

  if (input.brake) {
    const onGround = state.position.y <= 2.5;
    speed = Math.max(0, speed - (onGround ? 28 : 12) * safeDt);
  }

  const cosPitch = Math.cos(pitch);
  const forwardX = Math.sin(yaw) * cosPitch;
  const forwardY = Math.sin(pitch);
  const forwardZ = -Math.cos(yaw) * cosPitch;

  let windX = 0;
  let windY = 0;
  let windZ = 0;
  let inThermal = false;

  for (const t of thermals) {
    const dx = state.position.x - t.position.x;
    const dz = state.position.z - t.position.z;
    const horizDist = Math.hypot(dx, dz);
    const withinY = Math.abs(state.position.y - t.position.y) <= t.height * 0.5;

    if (horizDist <= t.radius && withinY) {
      inThermal = true;
      const strength = 1 - horizDist / t.radius;
      windY += t.liftForce * strength;
      windX += t.windDir.x * strength;
      windZ += t.windDir.z * strength;
    }
  }

  const vx = forwardX * speed + windX;
  const vy = forwardY * speed + windY - 9.81 * 0.14 * safeDt;
  const vz = forwardZ * speed + windZ;

  const nextX = state.position.x + vx * safeDt;
  const nextZ = state.position.z + vz * safeDt;
  const nextY = state.position.y + vy * safeDt;

  const touchesGround = nextY <= 1.2;
  const runwaySafe = isOnRunway(nextX, nextZ, yaw, roll, runway, true);
  const maxSpeedMs = ARRIVAL_TOUCHDOWN_TOLERANCE.maxTouchdownSpeedKmh / 3.6;
  const hardImpact = vy < -ARRIVAL_TOUCHDOWN_TOLERANCE.maxSinkRateMs || speed > maxSpeedMs;

  const crashed = touchesGround && (!runwaySafe || hardImpact);
  const isLandingTouchdown = touchesGround && !crashed;

  const nextPhase: FlightState['phase'] = crashed
    ? state.phase
    : isLandingTouchdown
      ? 'landing'
      : state.phase === 'landing' && nextY > 4
        ? 'airborne'
        : state.phase;

  return {
    ...state,
    phase: nextPhase,
    position: {
      x: nextX,
      y: Math.max(1.0, nextY),
      z: nextZ,
    },
    velocity: { x: vx, y: vy, z: vz },
    pitch: isLandingTouchdown ? 0 : pitch,
    roll: isLandingTouchdown ? 0 : roll,
    yaw,
    speed,
    boostEnergy: inThermal ? Math.min(100, boostEnergy + 18 * safeDt) : boostEnergy,
    inThermal,
    crashed,
  };
}

export function checkRingPass(
  state: FlightState,
  rings: FlightRing[],
): { passedRing: FlightRing | null; nextState: FlightState } {
  let passedRing: FlightRing | null = null;
  let score = state.score;
  let ringsCleared = state.ringsCleared;

  for (const ring of rings) {
    if (ring.passed) continue;

    const dx = state.position.x - ring.position.x;
    const dy = state.position.y - ring.position.y;
    const dz = state.position.z - ring.position.z;
    const dist = Math.hypot(dx, dy, dz);

    if (dist <= ring.radius) {
      ring.passed = true;
      passedRing = ring;
      ringsCleared += 1;
      score += 250;
      break;
    }
  }

  return {
    passedRing,
    nextState: {
      ...state,
      score,
      ringsCleared,
    },
  };
}
