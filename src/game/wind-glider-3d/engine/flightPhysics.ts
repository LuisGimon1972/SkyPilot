import type { FlightInput, FlightRing, FlightState, ThermalZone } from '../types/flight.types';

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

export function stepFlightPhysics(
  state: FlightState,
  input: FlightInput,
  thermals: ThermalZone[],
  dt: number,
): FlightState {
  if (state.crashed) return state;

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

  const wantsBoost = input.boost && state.boostEnergy > 2;
  const boostEnergy = wantsBoost
    ? Math.max(0, state.boostEnergy - 28 * safeDt)
    : Math.min(100, state.boostEnergy + 12 * safeDt);

  const baseSpeed = wantsBoost ? 46 : 28;
  const speed = lerp(state.speed, baseSpeed, safeDt * 3.5);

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
  const vy = forwardY * speed + windY - 1.4 * safeDt;
  const vz = forwardZ * speed + windZ;

  const nextY = state.position.y + vy * safeDt;
  const crashed = nextY <= 1.2;

  return {
    ...state,
    position: {
      x: state.position.x + vx * safeDt,
      y: Math.max(1.2, nextY),
      z: state.position.z + vz * safeDt,
    },
    velocity: { x: vx, y: vy, z: vz },
    pitch,
    roll,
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
