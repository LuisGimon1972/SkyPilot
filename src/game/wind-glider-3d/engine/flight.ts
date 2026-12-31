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

const TOUCHDOWN_ALTITUDE_M = 1.0;
const MAX_LANDING_SPEED_MS = 70 / 3.6; // 70 km/h
const MAX_HEADING_ERROR_RAD = 0.72; // ~41° para facilitar aproximação diagonal do Nível 2

function shortestAngleDiff(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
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

export function evaluateLanding(
  state: FlightState,
  runway: RunwaySpec,
  verticalSpeed: number,
  touchdownSpeed = state.speed,
): LandingEvaluation {
  const { localX, localZ } = getRunwayLocalCoords(state.position.x, state.position.z, runway);
  const onRunway =
    Math.abs(localX) <= runway.width * 1.25 && Math.abs(localZ) <= runway.length * 1.1;

  const headingError = shortestAngleDiff(state.yaw, runway.heading);
  const reciprocalError = shortestAngleDiff(state.yaw, runway.heading + Math.PI);
  const aligned = Math.min(headingError, reciprocalError) <= MAX_HEADING_ERROR_RAD;
  const sinkRate = Math.abs(verticalSpeed);

  if (!onRunway || sinkRate > 26 || touchdownSpeed > MAX_LANDING_SPEED_MS + 3) {
    return {
      grade: 'CRASH',
      scoreDelta: -300,
      verticalSpeed,
      touchdownSpeed,
      aligned,
      onRunway,
      summary: !onRunway
        ? 'Toque fora da pista.'
        : sinkRate > 26
          ? 'Impacto vertical forte demais.'
          : 'Velocidade de toque acima de 70 km/h.',
    };
  }

  let points = 500;
  if (!aligned) points -= 150;
  if (sinkRate > 12) points -= 140;
  if (Math.abs(localX) > runway.width * 0.5) points -= 80;

  const grade: LandingEvaluation['grade'] =
    points >= 460 ? 'S' : points >= 360 ? 'A' : points >= 260 ? 'B' : 'C';

  return {
    grade,
    scoreDelta: points,
    verticalSpeed,
    touchdownSpeed,
    aligned,
    onRunway,
    summary: `Pouso ${grade} na pista (descida ${sinkRate.toFixed(1)} m/s).`,
  };
}

export function evaluateLandingAttempt(
  state: FlightState,
  runway?: RunwaySpec,
  ignorePriorCrash = false,
): LandingEvaluation {
  if (!runway) {
    return {
      grade: 'CRASH',
      scoreDelta: 0,
      verticalSpeed: state.velocity.y,
      touchdownSpeed: state.speed,
      aligned: false,
      onRunway: false,
      summary: 'Pista não definida para avaliação.',
    };
  }

  const evalResult = evaluateLanding(state, runway, state.velocity.y, state.speed);
  if (!ignorePriorCrash && state.crashed && evalResult.grade !== 'CRASH') {
    return {
      ...evalResult,
      grade: 'CRASH',
      scoreDelta: -300,
      summary: 'Colisão durante o voo ou pouso.',
    };
  }

  return evalResult;
}

function evaluateTakeoff(state: FlightState, runway: RunwaySpec): TakeoffEvaluation {
  const startZ = runway.z + runway.length * 0.5;
  const traveled = clamp((startZ - state.position.z) / runway.length, 0, 1);
  const { localX } = getRunwayLocalCoords(state.position.x, state.position.z, runway);
  const lateralError = Math.abs(localX);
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
  let pitchCmd = Math.abs(input.pitch) > 0.05 ? clamp(input.pitch, -1, 1) : 0;
  const yawCmd = Math.abs(input.yaw) > 0.05 ? clamp(input.yaw, -1, 1) : 0;

  if (state.position.y <= TOUCHDOWN_ALTITUDE_M && pitchCmd < 0) {
    pitchCmd = 0;
  }

  const wantsBrake = Boolean(input.brake);
  const wantsBoost = Boolean(input.boost) && state.boostEnergy > 2 && !wantsBrake;
  const boostEnergy = wantsBoost
    ? Math.max(0, state.boostEnergy - 28 * safeDt)
    : Math.min(100, state.boostEnergy + 12 * safeDt);

  // Fase 1: corrida de descolagem na pista
  if (state.phase === 'takeoff' && runway) {
    const targetSpeed = wantsBrake ? 0 : wantsBoost ? 44 : 31;
    const speed = lerp(state.speed, targetSpeed, safeDt * (wantsBrake ? 5.0 : 2.2));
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
      return {
        ...state,
        position: { x: nextX, y: TOUCHDOWN_ALTITUDE_M, z: nextZ },
        velocity: { x: 0, y: 0, z: 0 },
        speed: 0,
        boostEnergy,
        crashed: true,
        crashReason: 'takeoff',
        takeoffEval: null,
        landingEval: null,
      };
    }

    return {
      ...state,
      position: { x: nextX, y: TOUCHDOWN_ALTITUDE_M, z: nextZ },
      velocity: { x: vx, y: 0, z: vz },
      pitch,
      roll,
      yaw,
      speed,
      boostEnergy,
    };
  }

  const targetRoll = wantsBrake && state.position.y <= 3.0 ? 0 : rollCmd * 0.95;
  const targetPitch = wantsBrake && state.position.y <= 3.0 ? 0 : pitchCmd * 0.65;

  const roll = lerp(state.roll, targetRoll, safeDt * (rollCmd !== 0 ? 9.5 : 4.5));
  const pitch = lerp(state.pitch, targetPitch, safeDt * (pitchCmd !== 0 ? 7 : 5.5));

  const bankTurn = roll * 1.45;
  const yawRate = wantsBrake && state.position.y <= 3.0 ? 0.2 : 1;
  const yaw = state.yaw + (yawCmd * turnSpeed + bankTurn) * yawRate * safeDt;

  let speed: number;
  if (state.phase === 'landing') {
    if (wantsBrake) {
      const decel = state.position.y <= 3.0 ? 26 : 14;
      speed = Math.max(0, state.speed - decel * safeDt);
    } else {
      speed = lerp(state.speed, wantsBoost ? 32 : 19, safeDt * 3.0);
    }
  } else {
    const baseSpeed = wantsBrake ? 12 : wantsBoost ? 46 : 28;
    speed = lerp(state.speed, baseSpeed, safeDt * (wantsBrake ? 5.0 : 3.5));
  }

  const cosPitch = Math.cos(pitch);
  const forwardX = Math.sin(yaw) * cosPitch;
  const forwardY =
    wantsBrake && state.position.y <= 3.0 ? Math.min(0, Math.sin(pitch)) : Math.sin(pitch);
  const forwardZ = -Math.cos(yaw) * cosPitch;

  let windX = 0;
  let windY = 0;
  let windZ = 0;
  let inThermal = false;

  if (!wantsBrake) {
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
  }

  const isAltitudeHold = state.phase === 'airborne' && pitchCmd === 0 && !wantsBrake;
  const gravityDrop = isAltitudeHold ? 0 : 2.4;

  const vx = forwardX * speed + windX;
  const vy = isAltitudeHold
    ? lerp(state.velocity.y, windY, safeDt * 10)
    : forwardY * speed + windY - gravityDrop;
  const vz = forwardZ * speed + windZ;

  const nextY = state.position.y + vy * safeDt;
  const touchedGround = nextY <= TOUCHDOWN_ALTITUDE_M + 0.15;

  const position = {
    x: state.position.x + vx * safeDt,
    y: Math.max(TOUCHDOWN_ALTITUDE_M, nextY),
    z: state.position.z + vz * safeDt,
  };

  if (touchedGround && runway) {
    const { localX, localZ } = getRunwayLocalCoords(position.x, position.z, runway);
    const overRunway =
      Math.abs(localX) <= runway.width * 1.25 && Math.abs(localZ) <= runway.length * 1.1;

    const headingError = Math.min(
      shortestAngleDiff(yaw, runway.heading),
      shortestAngleDiff(yaw, runway.heading + Math.PI),
    );
    const aligned = headingError <= MAX_HEADING_ERROR_RAD && Math.abs(roll) <= 0.55;
    const withinSpeedLimit = state.speed <= MAX_LANDING_SPEED_MS + 3;

    if (overRunway && aligned && withinSpeedLimit) {
      const brakingRate = wantsBrake ? 6.5 : 1.6;
      const targetRolloutSpeed = wantsBrake ? 0 : Math.min(state.speed, 8);
      const nextSpeed = Math.max(0, lerp(state.speed, targetRolloutSpeed, safeDt * brakingRate));

      const dirX = Math.sin(yaw);
      const dirZ = -Math.cos(yaw);
      const rolloutPos = {
        x: state.position.x + dirX * nextSpeed * safeDt,
        y: TOUCHDOWN_ALTITUDE_M,
        z: state.position.z + dirZ * nextSpeed * safeDt,
      };

      if (nextSpeed > 0.6) {
        return {
          ...state,
          phase: 'landing',
          position: rolloutPos,
          velocity: { x: dirX * nextSpeed, y: 0, z: dirZ * nextSpeed },
          pitch: 0,
          roll: lerp(state.roll, 0, safeDt * 6),
          yaw,
          speed: nextSpeed,
          boostEnergy,
          inThermal: false,
          crashed: false,
          crashReason: null,
        };
      }

      const evalState: FlightState = {
        ...state,
        position: rolloutPos,
        velocity: { x: 0, y: 0, z: 0 },
        yaw,
        speed: 0,
      };
      const landingEval = evaluateLanding(evalState, runway, vy, state.speed);
      const crashed = landingEval.grade === 'CRASH';

      return {
        ...state,
        position: rolloutPos,
        velocity: { x: 0, y: 0, z: 0 },
        pitch: 0,
        roll: 0,
        yaw,
        speed: 0,
        boostEnergy,
        inThermal: false,
        crashed,
        crashReason: crashed ? 'runway' : null,
        phase: crashed ? state.phase : 'finished',
        landingEval: crashed ? null : landingEval,
        score: crashed ? state.score : state.score + landingEval.scoreDelta,
      };
    }

    return {
      ...state,
      position,
      velocity: { x: 0, y: 0, z: 0 },
      pitch: 0,
      roll: 0,
      yaw,
      speed: 0,
      boostEnergy,
      inThermal: false,
      crashed: true,
      crashReason: 'runway',
      landingEval: null,
    };
  }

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
    crashed: false,
    crashReason: null,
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
