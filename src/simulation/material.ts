import { SolidsError } from '../errors';
import type { Vec3 } from '../math/vec3';
import { parseColor } from '../rendering/color';
import type { SimulationConfig } from './config';
import { PARTICLES_PER_CELL, SHEAR_SHARE } from './config';

export type MaterialName = 'sand' | 'dampSand' | 'gravel' | 'dirt' | 'clay' | 'mud' | 'snow';

/** What a pile is made of. Every value has a default from `base`. */
export interface MaterialOptions {
  /** Preset to start from. Defaults to `sand`. */
  base?: MaterialName;
  /** Of the loose material including the air in it, in kg/m³. */
  density?: number;
  /** Angle of internal friction in degrees. Roughly the steepest slope a dry pile can hold. */
  friction?: number;
  /** How hard dry grains stick together, in pascals. 0 runs freely, 1000 holds a small cliff. */
  cohesion?: number;
  /** Cohesion when damp, in pascals. Soaked material loses most of it again. */
  dampCohesion?: number;
  /** How fast the grains lose their hold when sheared. 0 deforms like clay, 20 crumbles. */
  brittleness?: number;
  /** Share of a broken hold that comes back per second while pressed together. */
  healing?: number;
  /** Kinematic viscosity in m²/s, for material that oozes. */
  viscosity?: number;
  /** How much it swings back after a push. 0 stays as it was bent, 1 wobbles like jelly. */
  springiness?: number;
  /** Water it starts with, from 0 for dry to 1 for soaked. Wet material looks darker. */
  wetness?: number;
  /** `#rgb` or `#rrggbb`, when dry. */
  color?: string;
  /** Difference in brightness between grains, 0 to 1. */
  variation?: number;
  /** Size of the drawn grains in metres. Does not change the physics. */
  grainSize?: number;
}

export type Material = Required<Omit<MaterialOptions, 'base'>>;

export const MATERIALS: Readonly<Record<MaterialName, Material>> = {
  sand: {
    density: 1600,
    friction: 34,
    cohesion: 0,
    dampCohesion: 900,
    brittleness: 12,
    healing: 0.5,
    viscosity: 0,
    springiness: 0,
    wetness: 0,
    color: '#d9b77e',
    variation: 0.3,
    grainSize: 0.004,
  },
  dampSand: {
    density: 1750,
    friction: 36,
    cohesion: 300,
    dampCohesion: 900,
    brittleness: 8,
    healing: 1,
    viscosity: 0,
    springiness: 0,
    wetness: 0.35,
    color: '#d9b77e',
    variation: 0.26,
    grainSize: 0.004,
  },
  gravel: {
    density: 1700,
    friction: 42,
    cohesion: 0,
    dampCohesion: 0,
    brittleness: 20,
    healing: 0,
    viscosity: 0,
    springiness: 0,
    wetness: 0,
    color: '#8d8a85',
    variation: 0.6,
    grainSize: 0.014,
  },
  dirt: {
    density: 1350,
    friction: 33,
    cohesion: 350,
    dampCohesion: 1100,
    brittleness: 6,
    healing: 0.5,
    viscosity: 0,
    springiness: 0,
    wetness: 0.1,
    color: '#6f4e34',
    variation: 0.5,
    grainSize: 0.007,
  },
  clay: {
    density: 1800,
    friction: 18,
    cohesion: 2500,
    dampCohesion: 1500,
    brittleness: 0.8,
    healing: 3,
    viscosity: 0.002,
    springiness: 0,
    wetness: 0.25,
    color: '#b56f4a',
    variation: 0.1,
    grainSize: 0.005,
  },
  mud: {
    density: 1700,
    friction: 6,
    cohesion: 60,
    dampCohesion: 60,
    brittleness: 0,
    healing: 5,
    viscosity: 0.008,
    springiness: 0,
    wetness: 0.8,
    color: '#7d6148',
    variation: 0.12,
    grainSize: 0.005,
  },
  snow: {
    density: 350,
    friction: 32,
    cohesion: 450,
    dampCohesion: 700,
    brittleness: 3,
    healing: 2,
    viscosity: 0,
    springiness: 0,
    wetness: 0,
    color: '#cfd6de',
    variation: 0.07,
    grainSize: 0.004,
  },
};

export function resolveMaterial(material: MaterialName | MaterialOptions): Material {
  const { base = 'sand', ...changes } =
    typeof material === 'string' ? { base: material } : material;
  if (!(base in MATERIALS)) {
    throw new SolidsError('invalid-option', `Unknown material "${String(base)}"`);
  }
  const given = Object.entries(changes).filter(([, value]) => value !== undefined);
  const resolved: Material = { ...MATERIALS[base], ...Object.fromEntries(given) };
  if (!(resolved.density > 0)) {
    throw new SolidsError('invalid-option', 'density must be greater than 0');
  }
  if (!(resolved.friction >= 0 && resolved.friction < 80)) {
    throw new SolidsError('invalid-option', 'friction must be between 0 and 80 degrees');
  }
  for (const key of ['cohesion', 'dampCohesion', 'brittleness', 'healing', 'viscosity'] as const) {
    if (!(resolved[key] >= 0)) {
      throw new SolidsError('invalid-option', `${key} cannot be negative`);
    }
  }
  if (!(resolved.springiness >= 0 && resolved.springiness <= 1)) {
    throw new SolidsError('invalid-option', 'springiness must be between 0 and 1');
  }
  if (!(resolved.grainSize > 0)) {
    throw new SolidsError('invalid-option', 'grainSize must be greater than 0');
  }
  return resolved;
}

const WATER_DENSITY = 1000;
/** m/s² */
const GRAVITY = 9.81;
/** Strongest cohesion, as the stretch it stands for. More bends like rubber before it breaks. */
const MAX_TENSION = 0.4;
/** Explicit viscosity is unstable above roughly 1/6, in cells² per substep. */
const MAX_VISCOSITY = 0.1;

export interface SolverMaterial {
  readonly density: number;
  readonly frictionSlope: number;
  readonly tension: number;
  readonly dampTension: number;
  readonly brittleness: number;
  readonly healing: number;
  readonly viscosity: number;
  readonly springiness: number;
  readonly variation: number;
  readonly color: Vec3;
  readonly grainSize: number;
  readonly cohesion: number;
  readonly dampCohesion: number;
  readonly slope: number;
  readonly weight: number;
  readonly bearing: Vec3;
}

/**
 * How much more than its cohesion and its weight soil can bear, depending on its angle of friction in
 * degrees: for cohesion, for the weight of the soil beside a wheel, and for that below it. After
 * Terzaghi, Prandtl and Vesic.
 */
export function bearingFactors(friction: number): Vec3 {
  const angle = (Math.max(friction, 0.1) * Math.PI) / 180;
  const forDepth = Math.exp(Math.PI * Math.tan(angle)) * Math.tan(Math.PI / 4 + angle / 2) ** 2;
  return [(forDepth - 1) / Math.tan(angle), forDepth, 2 * (forDepth + 1) * Math.tan(angle)];
}

/** Converts a material to cells, substeps and particles. */
export function toSolverMaterial(material: Material, config: SimulationConfig): SolverMaterial {
  const { cellSize, timeStep, stiffness } = config;
  const sine = Math.sin((material.friction * Math.PI) / 180);
  // Drucker-Prager cone that matches Mohr-Coulomb in plane strain, which is how slopes fail. The
  // usual one through the outer corners holds slopes that are too steep. The 5/6 turns a ratio of
  // stresses into one of strains.
  const frictionSlope = Math.SQRT2 * sine * (5 / 6);
  const shear = stiffness * SHEAR_SHARE;
  // Bulk modulus per unit of density. With both Lamé constants equal, K = 5/3 of the shear modulus.
  const bulk = (5 / 3) * shear;
  const tangent = Math.max(sine / Math.sqrt(1 - sine * sine), 0.1);
  const tension = (pascals: number) => {
    const pressure = (pascals / material.density) * (timeStep / cellSize) ** 2;
    return Math.min(pressure / tangent / bulk, MAX_TENSION);
  };
  // From pascals to momentum per substep on a square cell.
  const perCell = (PARTICLES_PER_CELL * timeStep ** 2) / (WATER_DENSITY * cellSize ** 2);
  const [forCohesion, forDepth, forWidth] = bearingFactors(material.friction);
  const weight = material.density * GRAVITY * cellSize;
  return {
    cohesion: material.cohesion * perCell,
    dampCohesion: material.dampCohesion * perCell,
    slope: Math.tan((material.friction * Math.PI) / 180),
    weight: weight * perCell,
    bearing: [forCohesion, forDepth * weight * perCell, 0.5 * forWidth * weight * perCell],
    density: material.density / WATER_DENSITY,
    frictionSlope,
    tension: tension(material.cohesion),
    dampTension: tension(material.dampCohesion),
    brittleness: material.brittleness,
    healing: 1 - Math.exp(-material.healing * timeStep),
    viscosity: Math.min((material.viscosity * timeStep) / cellSize ** 2, MAX_VISCOSITY),
    springiness: material.springiness,
    variation: material.variation,
    color: parseColor(material.color),
    grainSize: material.grainSize,
  };
}

/** Mass of one particle, where a particle of water in the same solver is 1. */
export const particleMass = (material: Material): number => material.density / WATER_DENSITY;
