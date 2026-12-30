export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ThermalZone {
  id: string;
  position: Vec3;
  radius: number;
  height: number;
  liftForce: number;
  windDir: Vec3;
}

export interface FlightRing {
  id: string;
  position: Vec3;
  radius: number;
  passed: boolean;
}

export interface FlightInput {
  pitch: number; // -1..1
  roll: number; // -1..1
  yaw: number; // -1..1
  boost: boolean;
  brake?: boolean;
}

export type FlightPhase = 'takeoff' | 'airborne' | 'landing' | 'finished';

export type CrashReason = 'mountain' | 'runway' | 'takeoff' | 'terrain';

export interface RunwaySpec {
  /** Centro da pista no plano XZ */
  x: number;
  z: number;
  width: number;
  length: number;
  /** Direção da pista (0 = aponta para -Z) */
  heading: number;
  /** Velocidade mínima para rotação/descolagem (m/s) */
  rotationSpeed: number;
}

export type TakeoffRating = 'Perfeita' | 'Boa' | 'Tardia' | 'Abortada';

export interface TakeoffEvaluation {
  rating: TakeoffRating;
  scoreDelta: number;
  liftoffSpeed: number;
  liftoffDistanceRatio: number; // 0..1 ao longo da pista
  summary: string;
}

export type LandingGrade = 'S' | 'A' | 'B' | 'C' | 'CRASH';

export interface LandingEvaluation {
  grade: LandingGrade;
  scoreDelta: number;
  verticalSpeed: number; // m/s no toque
  touchdownSpeed: number; // m/s no toque
  aligned: boolean;
  onRunway: boolean;
  summary: string;
}

export interface FlightEvaluation {
  takeoff: TakeoffEvaluation | null;
  landing: LandingEvaluation | null;
  totalScore: number;
  outcome?: string;
  isPerfectLanding?: boolean;
  crashReason?: CrashReason;
}

export interface FlightState {
  position: Vec3;
  velocity: Vec3;
  pitch: number;
  roll: number;
  yaw: number;
  speed: number;
  boostEnergy: number; // 0..100
  inThermal: boolean;
  score: number;
  ringsCleared: number;
  crashed: boolean;
  crashReason?: CrashReason | null;
  phase: FlightPhase;
  takeoffEval: TakeoffEvaluation | null;
  landingEval: LandingEvaluation | null;
}

export interface FlightTelemetry {
  speed: number;
  altitude: number;
  boost: number;
  inThermal: boolean;
  score: number;
  ringsCleared: number;
  totalRings: number;
  crashed: boolean;
  crashReason?: CrashReason | null;
  phase: FlightPhase;
  takeoffRating: TakeoffRating | null;
  landingGrade: LandingGrade | null;
  braking?: boolean;
}
