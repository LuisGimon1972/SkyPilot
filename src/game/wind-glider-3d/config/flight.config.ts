import type { FlightRing, FlightState, RunwaySpec, ThermalZone } from '../types/flight.types';

export const SKY_PILOT_MUTE_STORAGE_KEY = 'sky_pilot_game_muted_v1';

/** Tolerâncias de pouso e rollout para evitar colisão falsa na cabeceira ou nas bordas */
export const ARRIVAL_TOUCHDOWN_TOLERANCE = {
  /** Multiplicador lateral sobre a meia-largura da pista */
  lateralMultiplier: 1.35,
  /** Margem extra antes da cabeceira de aproximação (em metros, direção +Z) */
  extraApproachM: 110,
  /** Margem extra após o fim da pista (em metros, direção -Z) */
  extraRunoutM: 55,
  /** Tolerância máxima de alinhamento de rumo em radianos (~37° para cobrir a chegada diagonal do Nível 2) */
  maxHeadingErrorRad: 0.65,
  /** Tolerância máxima de inclinação lateral (roll) no toque em radianos (~26°) */
  maxRollErrorRad: 0.45,
  /** Velocidade vertical máxima segura (m/s) */
  maxSinkRateMs: 24,
  /** Velocidade horizontal máxima segura no toque (km/h) */
  maxTouchdownSpeedKmh: 72,
} as const;

/** Pista de saída (alinhada ao eixo Z): decolagem em +Z indo para -Z */
export const RUNWAY_SPEC: RunwaySpec = {
  x: 0,
  z: 20,
  width: 28,
  length: 240,
  heading: 0, // 0 = aponta para -Z
  rotationSpeed: 26,
};

export const RUNWAY_BOUNDS = {
  halfWidth: RUNWAY_SPEC.width * 0.5,
  halfLength: RUNWAY_SPEC.length * 0.5,
  /** Cabeceira sul (+Z): início da corrida de decolagem */
  takeoffZ: RUNWAY_SPEC.z + RUNWAY_SPEC.length * 0.5,
  /** Cabeceira norte (-Z): referência de saída em direção ao circuito */
  landingZ: RUNWAY_SPEC.z - RUNWAY_SPEC.length * 0.5,
} as const;

/** Réplica separada no extremo oposto do mar para chegada/pouso após os anéis */
export const ARRIVAL_RUNWAY_SPEC: RunwaySpec = {
  x: RUNWAY_SPEC.x,
  z: -560,
  width: RUNWAY_SPEC.width,
  length: RUNWAY_SPEC.length,
  heading: 0, // Alinhada ao eixo -Z para quem chega de r4 (-350)
  rotationSpeed: RUNWAY_SPEC.rotationSpeed,
};

export const ARRIVAL_RUNWAY_BOUNDS = {
  halfWidth: ARRIVAL_RUNWAY_SPEC.width * 0.5,
  halfLength: ARRIVAL_RUNWAY_SPEC.length * 0.5,
  /** Extremidade mais próxima do circuito de anéis (-Z) */
  approachThresholdZ: ARRIVAL_RUNWAY_SPEC.z + ARRIVAL_RUNWAY_SPEC.length * 0.5,
  /** Extremidade mais afastada no horizonte */
  farEndZ: ARRIVAL_RUNWAY_SPEC.z - ARRIVAL_RUNWAY_SPEC.length * 0.5,
  /** Limites estendidos apenas para validação física de pouso/rollout */
  safeHalfWidth: ARRIVAL_RUNWAY_SPEC.width * 0.5 * ARRIVAL_TOUCHDOWN_TOLERANCE.lateralMultiplier,
  safeApproachZ:
    ARRIVAL_RUNWAY_SPEC.z +
    ARRIVAL_RUNWAY_SPEC.length * 0.5 +
    ARRIVAL_TOUCHDOWN_TOLERANCE.extraApproachM,
  safeFarEndZ:
    ARRIVAL_RUNWAY_SPEC.z -
    ARRIVAL_RUNWAY_SPEC.length * 0.5 -
    ARRIVAL_TOUCHDOWN_TOLERANCE.extraRunoutM,
} as const;

export const INITIAL_FLIGHT_STATE: FlightState = {
  // Cabeceira de decolagem (+Z), apontando para -Z
  position: { x: 0, y: 1.2, z: RUNWAY_SPEC.z + RUNWAY_SPEC.length * 0.42 },
  velocity: { x: 0, y: 0, z: 0 },
  pitch: 0,
  roll: 0,
  yaw: 0,
  speed: 0,
  boostEnergy: 100,
  inThermal: false,
  score: 0,
  ringsCleared: 0,
  crashed: false,
  phase: 'takeoff',
  takeoffEval: null,
  landingEval: null,
};

export const INITIAL_THERMALS: ThermalZone[] = [
  {
    id: 't1',
    position: { x: 0, y: 26, z: -115 },
    radius: 18,
    height: 60,
    liftForce: 11,
    windDir: { x: 2, y: 0, z: -4 },
  },
  {
    id: 't2',
    position: { x: 24, y: 34, z: -225 },
    radius: 22,
    height: 70,
    liftForce: 13,
    windDir: { x: -3, y: 0, z: -5 },
  },
  {
    id: 't3',
    position: { x: -20, y: 36, z: -335 },
    radius: 20,
    height: 70,
    liftForce: 12,
    windDir: { x: 2.5, y: 0, z: -4.5 },
  },
];

export const INITIAL_RINGS: FlightRing[] = [
  { id: 'r1', position: { x: 0, y: 24, z: -105 }, radius: 11, passed: false },
  { id: 'r2', position: { x: 18, y: 32, z: -185 }, radius: 11, passed: false },
  { id: 'r3', position: { x: -14, y: 34, z: -275 }, radius: 11, passed: false },
  // Último anel alinhado ao corredor de aproximação da pista de chegada (-560)
  { id: 'r4', position: { x: 0, y: 22, z: -350 }, radius: 12, passed: false },
];
