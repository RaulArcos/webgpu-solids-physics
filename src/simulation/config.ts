import { SolidsError } from '../errors';
import { length, scale, type Vec3 } from '../math/vec3';
import { BLOCK_SIZE } from './layouts';

/** Tank dimensions in metres. */
export interface TankSize {
  readonly width: number;
  readonly height: number;
  readonly depth: number;
}

export type Quality = 'low' | 'medium' | 'high' | 'ultra';

/** Number of grid cells the tank is divided into. Cost grows a little faster than this. */
export const QUALITY_CELLS: Record<Quality, number> = {
  low: 40_000,
  medium: 90_000,
  high: 200_000,
  ultra: 400_000,
};

/** Thinnest tank the solver accepts, in cells. */
const MIN_CELLS = 4;

/** Particles in a cell of material at rest. The same as in webgpu-water-physics. */
export const PARTICLES_PER_CELL = 4;

/**
 * Real grains are far too stiff for a step of useful length. This is how many times faster than
 * sqrt(g * height) a pressure wave moves, which keeps a full pile from visibly squashing.
 */
const SOUND_SPEED_FACTOR = 2.5;

/** Cells a pressure wave may cross per substep. Higher is faster. Above 0.7, piles start to buzz. */
export const DEFAULT_STEP_MARGIN = 0.5;
const STEP_MARGIN_RANGE = [0.1, 0.7] as const;

/** Shear modulus as a share of the P-wave modulus, for a Poisson's ratio of 0.25. */
export const SHEAR_SHARE = 1 / 3;

/** Lowest height the step length may be based on, as a share of the tank. */
const MIN_STEP_HEIGHT = 0.2;

/** Most particles one compute dispatch can cover: 65535 workgroups of 64. */
const DISPATCH_LIMIT = 65_535 * 64;

/** Most blocks in a grid. Each is a workgroup, and a dispatch can start 65535 of them. */
const MAX_BLOCKS = 65_500;
/** How much larger cells get each time that a grid turns out to have too many blocks. */
const COARSER = 1.005;

const REFERENCE_GRAVITY = 9.81;

export interface SimulationOptions {
  readonly tank: TankSize;
  /** Number of grid cells to divide the tank into. */
  readonly cells: number;
  /** m/s² */
  readonly gravity: Vec3;
  /** Largest share of the tank that the material can fill, 0 to 1. */
  readonly maxFill: number;
  /** See `PerformanceOptions.stepMargin`. */
  readonly stepMargin?: number;
  /** Deepest pile to expect, in metres. Defaults to the tank height. Lower means longer steps. */
  readonly stepHeight?: number;
  /** See `PerformanceOptions.firmness`. */
  readonly firmness?: number;
}

/** The part that another engine decides when the two share a tank. */
export interface SharedGrid {
  readonly tank: TankSize;
  /** World position of the tank corner with the lowest coordinates. */
  readonly tankOrigin: Vec3;
  /** Metres. */
  readonly cellSize: number;
  /** Seconds. */
  readonly timeStep: number;
  readonly gridSize: Vec3;
  /**
   * Size of the tank in cells, when the grid is only a window that moves through it. Otherwise it
   * covers all of the tank.
   */
  readonly worldSize?: Vec3;
  /** Joins the two ends of the tank along x. */
  readonly isLooped?: boolean;
}

/** Everything the solver needs, derived once from physical units. */
export interface SimulationConfig extends Required<SharedGrid> {
  /** Distance between neighbouring particles at rest, in metres. */
  readonly particleSpacing: number;
  readonly maxParticles: number;
  /** P-wave modulus per unit of density, in solver units: cells and substeps. */
  readonly stiffness: number;
  /** Whether the grid is only a window onto the tank. */
  readonly isWindowed: boolean;
}

export function createSimulationConfig(options: SimulationOptions): SimulationConfig {
  const { tank: requested, cells: cellBudget, gravity, maxFill } = options;
  requirePositive('tank.width', requested.width);
  requirePositive('tank.height', requested.height);
  requirePositive('tank.depth', requested.depth);
  requirePositive('cells', cellBudget);

  const volume = requested.width * requested.height * requested.depth;
  const gridOf = (cell: number): Vec3 => {
    const cells = (size: number) => Math.max(MIN_CELLS, Math.round(size / cell));
    return [cells(requested.width), cells(requested.height), cells(requested.depth)];
  };
  const cellSize = fitCellSize(Math.cbrt(volume / cellBudget), gridOf);
  const gridSize = gridOf(cellSize);
  const [width, height, depth] = scale(gridSize, cellSize);
  const tank: TankSize = { width, height, depth };

  const margin = checkStepMargin(options.stepMargin);
  const stepHeight = Math.min(
    Math.max(options.stepHeight ?? height, height * MIN_STEP_HEIGHT),
    height,
  );
  const { firmness = 1 } = options;
  return completeConfig(
    {
      tank,
      tankOrigin: [-width / 2, 0, -depth / 2],
      cellSize,
      timeStep: stepSeconds({
        cellSize,
        gravity,
        height: stepHeight,
        firmness,
        stepMargin: margin,
      }),
      gridSize,
    },
    maxFill,
    margin,
  );
}

/** The size of the smallest cells, from `cellSize` up, whose grid is not too large for the GPU. */
function fitCellSize(cellSize: number, gridOf: (cellSize: number) => Vec3): number {
  const [x, y, z] = gridOf(cellSize).map((cells) => Math.ceil(cells / BLOCK_SIZE)) as [
    number,
    number,
    number,
  ];
  return x * y * z > MAX_BLOCKS ? fitCellSize(cellSize * COARSER, gridOf) : cellSize;
}

/** Longest step that keeps a pile of `height` metres from visibly squashing. */
export function stepSeconds(options: {
  readonly cellSize: number;
  readonly gravity: Vec3;
  readonly height: number;
  readonly firmness: number;
  readonly stepMargin: number;
}): number {
  const { cellSize, gravity, height, firmness, stepMargin } = options;
  if (!(firmness >= 0.25 && firmness <= 100)) {
    throw new SolidsError('invalid-option', 'firmness must be between 0.25 and 100');
  }
  const strength = Math.max(length(gravity), REFERENCE_GRAVITY);
  const soundSpeed = SOUND_SPEED_FACTOR * Math.sqrt(strength * height * firmness);
  return (stepMargin * cellSize) / soundSpeed;
}

/** Fills in the rest for a grid that already exists. */
export function completeConfig(
  grid: SharedGrid,
  maxFill: number,
  stepMargin = DEFAULT_STEP_MARGIN,
): SimulationConfig {
  if (!(maxFill > 0 && maxFill <= 1)) {
    throw new SolidsError('invalid-option', 'maxFill must be greater than 0 and at most 1');
  }
  const [x, y, z] = grid.gridSize;
  return {
    ...grid,
    isLooped: grid.isLooped ?? false,
    worldSize: grid.worldSize ?? grid.gridSize,
    isWindowed: grid.worldSize !== undefined,
    particleSpacing: grid.cellSize / Math.cbrt(PARTICLES_PER_CELL),
    maxParticles: Math.min(Math.ceil(x * y * z * PARTICLES_PER_CELL * maxFill), DISPATCH_LIMIT),
    stiffness: checkStepMargin(stepMargin) ** 2,
  };
}

export function worldToGrid(config: SimulationConfig, p: Vec3): Vec3 {
  const { tankOrigin: o, cellSize } = config;
  return [(p[0] - o[0]) / cellSize, (p[1] - o[1]) / cellSize, (p[2] - o[2]) / cellSize];
}

function checkStepMargin(margin = DEFAULT_STEP_MARGIN): number {
  const [low, high] = STEP_MARGIN_RANGE;
  if (!(margin >= low && margin <= high)) {
    throw new SolidsError('invalid-option', `stepMargin must be between ${low} and ${high}`);
  }
  return margin;
}

function requirePositive(name: string, value: number): void {
  if (!(value > 0 && Number.isFinite(value))) {
    throw new SolidsError('invalid-option', `${name} must be a positive number`);
  }
}
