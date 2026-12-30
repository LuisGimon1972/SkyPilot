import type {
  FlightInput,
  FlightRing,
  FlightState,
  LandingEvaluation,
  RunwaySpec,
  TakeoffEvaluation,
  ThermalZone,
} from '../types/flight.types';

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function shortestAngleDiff(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

export function evaluateLanding(
  state: FlightState,
  runway: RunwaySpec,
  verticalSpeed: number,
): LandingEvaluation {
  const dx = Math.abs(state.position.x - runway.x);
  const dz = Math.abs(state.position.z - runway.z);
  const onRunway = dx <= runway.width * 0.55 && dz <= runway.length * 0.55;
  const headingError = shortestAngleDiff(state.yaw, runway.heading);
  const aligned = headingError <= 0.35;
  const sinkRate = Math.abs(verticalSpeed);

  if (!onRunway || sinkRate > 16 || state.speed > 42) {
    return {
      grade: 'CRASH',
      scoreDelta: -300,
      verticalSpeed,
      touchdownSpeed: state.speed,
      aligned,
      onRunway,
      summary: !onRunway
        ? 'Toque fora da pista.'
        : sinkRate > 16
          ? 'Impacto vertical forte demais.'
          : 'Velocidade de toque excessiva.',
    };
  }

  let points = 500;
  if (!aligned) points -= 150;
  if (sinkRate > 9) points -= 140;
  if (dx > runway.width * 0.3) points -= 80;

  const grade: LandingEvaluation['grade'] =
    points >= 460 ? 'S' : points >= 360 ? 'A' : points >= 260 ? 'B' : 'C';

  return {
    grade,
    scoreDelta: points,
    verticalSpeed,
    touchdownSpeed: state.speed,
    aligned,
    onRunway,
    summary: `Pouso ${grade} na pista (descida ${sinkRate.toFixed(1)} m/s).`,
  };
}

function evaluateTakeoff(state: FlightState, runway: RunwaySpec): TakeoffEvaluation {
  const startZ = runway.z + runway.length * 0.5;
  const traveled = clamp((startZ - state.position.z) / runway.length, 0, 1);
  const lateralError = Math.abs(state.position.x - runway.x);
  const headingError = shortestAngleDiff(state.yaw, runway.heading);

  let points = 250;
  if (traveled > 0.82) points -= 90;
  if (lateralError > runway.width * 0.35) points -= 80;
  if (headingError > 0.3) points -= 60;

  let rating: TakeoffEvaluation['rating'] = 'Boa';
  if (points >= 220 && traveled <= 0.72) {
    rating = 'Perfeita';
  } else if (traveled > 0.82 || points < 150) {
    rating = 'Tardia';
  }

  return {
    rating,
    scoreDelta: points,
    liftoffSpeed: state.speed,
    liftoffDistanceRatio: traveled,
    summary: `Descolagem ${rating.toLowerCase()} a ${Math.round(state.speed * 3.6)} km/h.`,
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
  const turnSpeed = 2.65;

  const rollCmd = Math.abs(input.roll) > 0.05 ? clamp(input.roll, -1, 1) : 0;
  const pitchCmd = Math.abs(input.pitch) > 0.05 ? clamp(input.pitch, -1, 1) : 0;
  const yawCmd = Math.abs(input.yaw) > 0.05 ? clamp(input.yaw, -1, 1) : 0;

  const wantsBoost = input.boost && state.boostEnergy > 2;
  const boostEnergy = wantsBoost
    ? Math.max(0, state.boostEnergy - 28 * safeDt)
    : Math.min(100, state.boostEnergy + 12 * safeDt);

  // Fase 1: corrida de descolagem na pista
  if (state.phase === 'takeoff' && runway) {
    const targetSpeed = wantsBoost ? 44 : 31;
    const speed = lerp(state.speed, targetSpeed, safeDt * 2.2);
    const pitch = lerp(state.pitch, clamp(pitchCmd, -0.1, 0.35) * 0.45, safeDt * 5);
    const roll = lerp(state.roll, rollCmd * 0.15, safeDt * 6);
    const yaw = lerp(
      state.yaw + (yawCmd * 0.9 + rollCmd * 0.35) * safeDt,
      runway.heading,
      safeDt * 1.4,
    );

    const forwardX = Math.sin(yaw);
    const forwardZ = -Math.cos(yaw);
    const vx = forwardX * speed;
    const vz = forwardZ * speed;
    const nextX = state.position.x + vx * safeDt;
    const nextZ = state.position.z + vz * safeDt;

    const runwayEndZ = runway.z - runway.length * 0.5;
    const passedEnd = nextZ < runwayEndZ - 20;
    const canLiftoff = speed >= runway.rotationSpeed && pitchCmd > 0.2;

    if (canLiftoff) {
      const takeoffEval = evaluateTakeoff(state, runway);
      return {
        ...state,
        position: { x: nextX, y: 2.2, z: nextZ },
        velocity: { x: vx, y: 6.5, z: vz },
        pitch: 0.24,
        roll,
        yaw,
        speed,
        boostEnergy,
        phase: 'airborne',
        takeoffEval,
        score: state.score + takeoffEval.scoreDelta,
      };
    }

    if (passedEnd && speed < runway.rotationSpeed) {
      const abortedEval: TakeoffEvaluation = {
        rating: 'Abortada',
        scoreDelta: -200,
        liftoffSpeed: speed,
        liftoffDistanceRatio: 1,
        summary: 'Fim da pista sem velocidade de rotação.',
      };
      return {
        ...state,
        position: { x: nextX, y: 1.2, z: nextZ },
        velocity: { x: 0, y: 0, z: 0 },
        speed: 0,
        boostEnergy,
        crashed: true,
        takeoffEval: abortedEval,
        score: state.score + abortedEval.scoreDelta,
      };
    }

    return {
      ...state,
      position: { x: nextX, y: 1.2, z: nextZ },
      velocity: { x: vx, y: 0, z: vz },
      pitch,
      roll,
      yaw,
      speed,
      boostEnergy,
    };
  }

  // Roll lógico: -1 = esquerda, +1 = direita
  const targetRoll = rollCmd * 0.95;
  const targetPitch = pitchCmd * 0.65;

  const roll = lerp(state.roll, targetRoll, safeDt * (rollCmd !== 0 ? 9.5 : 4.5));
  const pitch = lerp(state.pitch, targetPitch, safeDt * (pitchCmd !== 0 ? 7 : 5.5));

  // Curva coordenada no mesmo sentido do rollCmd
  const bankTurn = roll * 1.45;
  const yaw = state.yaw + (yawCmd * turnSpeed + bankTurn) * safeDt;

  const baseSpeed = state.phase === 'landing' ? (wantsBoost ? 34 : 21) : wantsBoost ? 46 : 28;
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

  // Altitude hold em voo livre quando o comando de pitch está neutro
  const isAltitudeHold = state.phase === 'airborne' && pitchCmd === 0;
  const gravityDrop = isAltitudeHold ? 0 : 2.4;

  const vx = forwardX * speed + windX;
  const vy = isAltitudeHold
    ? lerp(state.velocity.y, windY, safeDt * 10)
    : forwardY * speed + windY - gravityDrop;
  const vz = forwardZ * speed + windZ;

  const nextY = state.position.y + vy * safeDt;
  const touchedGround = nextY <= 1.2;

  const position = {
    x: state.position.x + vx * safeDt,
    y: Math.max(1.2, nextY),
    z: state.position.z + vz * safeDt,
  };

  if (touchedGround && state.phase === 'landing' && runway) {
    const landingEval = evaluateLanding(
      { ...state, position, velocity: { x: vx, y: vy, z: vz }, yaw, speed },
      runway,
      vy,
    );
    const crashed = landingEval.grade === 'CRASH';
    return {
      ...state,
      position,
      velocity: { x: 0, y: 0, z: 0 },
      pitch: 0,
      roll: 0,
      yaw,
      speed: 0,
      boostEnergy,
      inThermal,
      crashed,
      phase: crashed ? state.phase : 'finished',
      landingEval,
      score: state.score + landingEval.scoreDelta,
    };
  }

  const crashed = touchedGround;

  return {
    ...state,
    position,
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

  const allRingsCleared = rings.length > 0 && ringsCleared >= rings.length;
  const nextPhase = state.phase === 'airborne' && allRingsCleared ? 'landing' : state.phase;

  return {
    passedRing,
    nextState: {
      ...state,
      score,
      ringsCleared,
      phase: nextPhase,
    },
  };
}
