import type { FlightRing, RunwaySpec } from '../types/flight.types';
import { ARRIVAL_RUNWAY_SPEC, INITIAL_RINGS, RUNWAY_SPEC } from './flight.config';

export type FlightLevelId = 1 | 2;

export type AircraftVariant = 'day-prop' | 'night-interceptor';

export interface LevelAtmosphere {
  skyHex: number;
  fogHex: number;
  fogDensity: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  hemiIntensity: number;
  sunHex: number;
  sunIntensity: number;
  seaHex: number;
  showSun: boolean;
  showStars: boolean;
  runwayLightsEmissive: boolean;
}

export interface FlightLevelConfig {
  id: FlightLevelId;
  name: string;
  aircraftVariant: AircraftVariant;
  aircraftColors: {
    bodyHex: number;
    accentHex: number;
    cockpitHex: number;
    trailHex: number;
  };
  takeoffRunway: RunwaySpec;
  arrivalRunway: RunwaySpec;
  rings: FlightRing[];
  atmosphere: LevelAtmosphere;
}

// Pista de chegada do Nível 2 na diagonal sobre o mar
export const NIGHT_ARRIVAL_RUNWAY_SPEC: RunwaySpec = {
  ...ARRIVAL_RUNWAY_SPEC,
  x: -420,
  z: -560,
  heading: Math.PI * 0.25, // 45° na diagonal
};

// Mantém os anéis do Nível 1 e adiciona +2 checkpoints no Nível 2
const EXTRA_NIGHT_RINGS: FlightRing[] = [
  {
    id: 'night-ring-extra-1',
    position: { x: -160, y: 58, z: -360 },
    radius: 11,
    passed: false,
  },
  {
    id: 'night-ring-extra-2',
    position: { x: -300, y: 34, z: -475 },
    radius: 11,
    passed: false,
  },
];

export const FLIGHT_LEVELS: Record<FlightLevelId, FlightLevelConfig> = {
  1: {
    id: 1,
    name: 'Dia — Costa',
    aircraftVariant: 'day-prop',
    aircraftColors: {
      bodyHex: 0xf8fafc,
      accentHex: 0x0284c7,
      cockpitHex: 0x0f172a,
      trailHex: 0xe2e8f0,
    },
    takeoffRunway: RUNWAY_SPEC,
    arrivalRunway: ARRIVAL_RUNWAY_SPEC,
    rings: structuredClone(INITIAL_RINGS),
    atmosphere: {
      skyHex: 0x60a5fa,
      fogHex: 0x93c5fd,
      fogDensity: 0.0014,
      hemiSkyHex: 0xe0f2fe,
      hemiGroundHex: 0x1e6091,
      hemiIntensity: 1.45,
      sunHex: 0xfff7ed,
      sunIntensity: 2.0,
      seaHex: 0x0e7490,
      showSun: true,
      showStars: false,
      runwayLightsEmissive: false,
    },
  },
  2: {
    id: 2,
    name: 'Noite — Diagonal Marítima',
    aircraftVariant: 'night-interceptor',
    aircraftColors: {
      bodyHex: 0x1e293b,
      accentHex: 0x38bdf8,
      cockpitHex: 0xf59e0b,
      trailHex: 0x38bdf8,
    },
    takeoffRunway: RUNWAY_SPEC,
    arrivalRunway: NIGHT_ARRIVAL_RUNWAY_SPEC,
    rings: [...structuredClone(INITIAL_RINGS), ...structuredClone(EXTRA_NIGHT_RINGS)],
    atmosphere: {
      skyHex: 0x070d1f,
      fogHex: 0x0b1633,
      fogDensity: 0.0018,
      hemiSkyHex: 0x38bdf8,
      hemiGroundHex: 0x091326,
      hemiIntensity: 0.55,
      sunHex: 0xbae6fd, // luar frio
      sunIntensity: 0.75,
      seaHex: 0x042f4a,
      showSun: false,
      showStars: true,
      runwayLightsEmissive: true,
    },
  },
};
