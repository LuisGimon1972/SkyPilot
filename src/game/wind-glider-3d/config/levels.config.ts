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

// Pista de chegada do Nível 2 em cima/direita na diagonal (saída permanece RUNWAY_SPEC)
export const NIGHT_ARRIVAL_RUNWAY_SPEC: RunwaySpec = {
  ...ARRIVAL_RUNWAY_SPEC,
  x: 185,
  z: -430,
  heading: Math.PI * 0.25, // 45° na diagonal
};

function buildNightTunnelRings(arrival: RunwaySpec): FlightRing[] {
  const halfLen = arrival.length * 0.5;
  const dirX = Math.sin(-arrival.heading);
  const dirZ = Math.cos(-arrival.heading);

  const penultimatePos = {
    x: arrival.x + dirX * (halfLen + 150),
    y: 44,
    z: arrival.z + dirZ * (halfLen + 150),
  };

  const finalPos = {
    x: arrival.x + dirX * (halfLen + 65),
    y: 26,
    z: arrival.z + dirZ * (halfLen + 65),
  };

  const start = { x: 0, y: 28, z: -105 };
  const waypoints: Array<{ x: number; y: number; z: number; radius: number }> = [];

  // Apenas pontos intermédios (nunca t = 1, para não duplicar penultimatePos)
  const midSteps = 3;
  for (let i = 0; i < midSteps; i++) {
    const t = i / midSteps; // 0, 0.33, 0.66
    const arcLift = Math.sin(t * Math.PI) * 30;
    waypoints.push({
      x: start.x + (penultimatePos.x - start.x) * t,
      y: start.y + (penultimatePos.y - start.y) * t + arcLift,
      z: start.z + (penultimatePos.z - start.z) * t,
      radius: 11.5,
    });
  }

  waypoints.push({ ...penultimatePos, radius: 11.5 }, { ...finalPos, radius: 12 });

  return waypoints.map((wp, idx) => ({
    id: `night-tunnel-${idx + 1}`,
    position: { x: wp.x, y: wp.y, z: wp.z },
    radius: wp.radius,
    passed: false,
  }));
}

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
    name: 'Noite — Túnel Diagonal',
    aircraftVariant: 'night-interceptor',
    aircraftColors: {
      bodyHex: 0x1e293b,
      accentHex: 0x38bdf8,
      cockpitHex: 0xf59e0b,
      trailHex: 0x38bdf8,
    },
    takeoffRunway: RUNWAY_SPEC,
    arrivalRunway: NIGHT_ARRIVAL_RUNWAY_SPEC,
    rings: buildNightTunnelRings(NIGHT_ARRIVAL_RUNWAY_SPEC),
    atmosphere: {
      skyHex: 0x070d1f,
      fogHex: 0x0b1633,
      fogDensity: 0.0009,
      hemiSkyHex: 0x38bdf8,
      hemiGroundHex: 0x091326,
      hemiIntensity: 0.85,
      sunHex: 0xbae6fd, // luar frio
      sunIntensity: 0.95,
      seaHex: 0x042f4a,
      showSun: false,
      showStars: true,
      runwayLightsEmissive: true,
    },
  },
};
