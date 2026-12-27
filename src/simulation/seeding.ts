import { SolidsError } from '../errors';
import type { Vec3 } from '../math/vec3';
import { PARTICLES_PER_CELL, SHEAR_SHARE, type SimulationConfig, type TankSize } from './config';
import type { Material } from './material';

/** Axis-aligned box in world space. */
export interface Box {
  readonly min: Vec3;
  readonly max: Vec3;
}

interface FillBase {
  /** Name of one of the `materials`, or of a built-in one. Defaults to the first material. */
  readonly material?: string;
  /** 0 is dry and 1 is soaked. Defaults to that of the material. */
  readonly wetness?: number;
}

/** A block of material. */
export interface BoxFill extends FillBase, Box {}

/** A height in metres, the same everywhere or as a function of the place. */
export type Height = number | ((x: number, z: number) => number);

/** A layer of material that follows a landscape. */
export interface TerrainFill extends FillBase {
  /** Top of the layer. */
  readonly height: Height;
  /** Bottom of the layer. Nothing is filled where it is above `height`. Defaults to the floor. */
  readonly base?: Height;
  /** The only part of the tank that it covers. */
  readonly area?: {
    readonly min: readonly [x: number, z: number];
    readonly max: readonly [x: number, z: number];
  };
}

export type Fill = BoxFill | TerrainFill;

/** One part of the starting material, clipped to the tank. */
export interface Layer {
  readonly material: number;
  readonly wetness: number;
  readonly min: readonly [x: number, z: number];
  readonly max: readonly [x: number, z: number];
  readonly base: (x: number, z: number) => number;
  readonly top: (x: number, z: number) => number;
}

/** Random offset from the lattice as a share of the spacing. */
const JITTER = 0.25;
/**
 * Each row is also moved along itself, by a share of the spacing that never repeats. Without it, rows
 * and columns show in the surface. Moving less than the full spacing keeps particles apart.
 */
const ROW_SHIFT = 0.6;
/** The multiples of these spread evenly between whole numbers. */
const SHIFT_PER_ROW = 0.618034;
const SHIFT_PER_LEVEL = 0.754878;

const rowShift = (row: number, level: number) =>
  (((row * SHIFT_PER_ROW + level * SHIFT_PER_LEVEL) % 1) - 0.5) * ROW_SHIFT;

/** Height of the solid ground in metres and the material it is drawn with. */
export type Ground = (
  x: number,
  z: number,
) => { readonly height: number; readonly material: number };

const heightFunction = (height: Height) => (typeof height === 'number' ? () => height : height);

export function toLayer(fill: Fill, material: number, tank: TankSize, defaultWetness = 0): Layer {
  const { wetness = defaultWetness } = fill;
  const [halfWidth, halfDepth] = [tank.width / 2, tank.depth / 2];
  const clamp = (y: number) => Math.min(Math.max(y, 0), tank.height);
  if ('min' in fill) {
    const [bottom, top] = [clamp(fill.min[1]), clamp(fill.max[1])];
    return {
      material,
      wetness,
      min: [Math.max(fill.min[0], -halfWidth), Math.max(fill.min[2], -halfDepth)],
      max: [Math.min(fill.max[0], halfWidth), Math.min(fill.max[2], halfDepth)],
      base: () => bottom,
      top: () => top,
    };
  }
  const base = heightFunction(fill.base ?? 0);
  const height = heightFunction(fill.height);
  const { min = [-Infinity, -Infinity], max = [Infinity, Infinity] } = fill.area ?? {};
  return {
    material,
    wetness,
    min: [Math.max(min[0], -halfWidth), Math.max(min[1], -halfDepth)],
    max: [Math.min(max[0], halfWidth), Math.min(max[1], halfDepth)],
    base: (x, z) => clamp(base(x, z)),
    top: (x, z) => clamp(height(x, z)),
  };
}

const covers = ({ min, max }: Layer, x: number, z: number) =>
  x >= min[0] && x <= max[0] && z >= min[1] && z <= max[1];

/** Total volume in m³ and highest point in metres. Sampled, so not exact for landscapes. */
export function measureLayers(layers: readonly Layer[]): { volume: number; height: number } {
  const SAMPLES = 48;
  let volume = 0;
  let height = 0;
  for (const { min, max, base, top } of layers) {
    const [width, depth] = [max[0] - min[0], max[1] - min[1]];
    if (width <= 0 || depth <= 0) continue;
    let sum = 0;
    for (let i = 0; i < SAMPLES; i++) {
      for (let j = 0; j < SAMPLES; j++) {
        const x = min[0] + ((i + 0.5) / SAMPLES) * width;
        const z = min[1] + ((j + 0.5) / SAMPLES) * depth;
        const [low, high] = [base(x, z), top(x, z)];
        if (Number.isNaN(low) || Number.isNaN(high)) {
          throw new SolidsError('invalid-option', 'A fill height is not a number');
        }
        if (high <= low) continue;
        sum += high - low;
        height = Math.max(height, high);
      }
    }
    volume += (sum / SAMPLES ** 2) * width * depth;
  }
  return { volume, height };
}

/** Whether any of the layers has material at this place. */
export function isFilled(layers: readonly Layer[], x: number, y: number, z: number): boolean {
  return layers.some(
    (layer) => covers(layer, x, z) && y >= layer.base(x, z) && y <= layer.top(x, z),
  );
}

/** Part of the tank that is worth simulating with particles. */
export interface Focus {
  /** How deep below the starting surface the material can move, in metres. */
  readonly depth: number;
  /** Middle of the area that can move, as x and z. Leave out `radius` for the whole tank. */
  readonly center?: readonly [x: number, z: number];
  readonly radius?: number;
}

/** Share of the radius over which the loose layer thins out. */
const FOCUS_EDGE = 0.35;

/** Everything below the loose layer becomes solid ground, which costs nothing to simulate. */
export function groundBelow(layers: readonly Layer[], focus: Focus): Ground {
  const { depth, center = [0, 0], radius = Infinity } = focus;
  if (!(depth > 0)) throw new SolidsError('invalid-option', 'focus.depth must be greater than 0');
  if (!(radius > 0)) throw new SolidsError('invalid-option', 'focus.radius must be greater than 0');
  return (x, z) => {
    // Follow the layers up from the floor. Material above a gap is not part of the ground.
    let surface = 0;
    const here = layers
      .filter((layer) => covers(layer, x, z))
      .map((layer) => ({ base: layer.base(x, z), top: layer.top(x, z), material: layer.material }))
      .sort((a, b) => a.base - b.base);
    for (const layer of here) {
      if (layer.top <= layer.base || layer.top <= surface) continue;
      if (layer.base > surface + 1e-3) break;
      surface = layer.top;
    }
    const distance = Math.hypot(x - center[0], z - center[1]) / radius;
    const t = Math.min(Math.max((1 - distance) / FOCUS_EDGE, 0), 1);
    const loose = depth * t * t * (3 - 2 * t);
    const height = Math.max(surface - loose, 0);
    // Where a layer begins right at the surface of the ground, that is not what lies below it.
    const below = here.findLast((layer) => layer.base < height - 1e-3 && layer.top > layer.base);
    return { height, material: below?.material ?? 0 };
  };
}

/** Particles ready to be added to a simulation. */
export interface Seeds {
  readonly count: number;
  /** Packed xyz world positions. */
  readonly positions: Float32Array;
  readonly materials: Uint8Array;
  readonly wetness: Float32Array;
}

/** Fills the layers with particles at rest density, stopping at the ground. */
export function seedLayers(
  layers: readonly Layer[],
  spacing: number,
  random: () => number,
  ground?: Ground,
): Seeds {
  let capacity = 1024;
  let count = 0;
  let positions = new Float32Array(capacity * 3);
  let materials = new Uint8Array(capacity);
  let wetness = new Float32Array(capacity);
  const grow = <T extends Float32Array | Uint8Array>(from: T, to: T) => (to.set(from), to);
  const push = (x: number, y: number, z: number, layer: Layer) => {
    if (count === capacity) {
      capacity *= 2;
      positions = grow(positions, new Float32Array(capacity * 3));
      materials = grow(materials, new Uint8Array(capacity));
      wetness = grow(wetness, new Float32Array(capacity));
    }
    positions.set([x, y, z], count * 3);
    materials[count] = layer.material;
    wetness[count] = layer.wetness;
    count++;
  };
  const jitter = () => 0.5 + (random() - 0.5) * JITTER;

  for (const layer of layers) {
    const { min, max } = layer;
    // Stretching the lattice a little makes every layer end exactly at its surface.
    const across = (axis: 0 | 1) => {
      const size = max[axis] - min[axis];
      const steps = size > 0 ? Math.max(Math.round(size / spacing), 1) : 0;
      return { steps, step: size / steps };
    };
    const [alongX, alongZ] = [across(0), across(1)];
    for (let k = 0; k < alongZ.steps; k++) {
      for (let i = 0; i < alongX.steps; i++) {
        const [centerX, centerZ] = [
          min[0] + (i + 0.5) * alongX.step,
          min[1] + (k + 0.5) * alongZ.step,
        ];
        const top = layer.top(centerX, centerZ);
        const floor = ground?.(centerX, centerZ).height ?? 0;
        const bottom = Math.max(layer.base(centerX, centerZ), floor);
        const steps = Math.round((top - bottom) / spacing);
        for (let j = 0; j < steps; j++) {
          push(
            min[0] + (i + jitter() + rowShift(k, j)) * alongX.step,
            bottom + ((j + jitter()) * (top - bottom)) / steps,
            min[1] + (k + jitter() + rowShift(i, j)) * alongZ.step,
            layer,
          );
        }
      }
    }
  }
  return {
    count,
    positions: positions.subarray(0, count * 3),
    materials: materials.subarray(0, count),
    wetness: wetness.subarray(0, count),
  };
}

/**
 * Strain that carries the weight of everything above each particle, packed as xyz. Without it, a
 * pile starts by dropping onto itself.
 */
export function restingStrain(
  seeds: Seeds,
  materials: readonly Material[],
  config: SimulationConfig,
  gravity: Vec3,
): Float32Array {
  const strain = new Float32Array(seeds.count * 3);
  const { worldSize, cellSize, tankOrigin, timeStep, stiffness } = config;
  const pull = -gravity[1] * (timeStep ** 2 / cellSize);
  if (!(pull > 0)) return strain;

  const [nx, ny, nz] = worldSize;
  const cellAlong = (i: number, axis: 0 | 1 | 2) => {
    const position = (seeds.positions[i * 3 + axis]! - tankOrigin[axis]) / cellSize;
    return Math.min(Math.max(Math.floor(position), 0), worldSize[axis] - 1);
  };
  // Only columns with something in them get a place, since a large world is mostly empty.
  const places = new Int32Array(nx * nz).fill(-1);
  let columns = 0;
  for (let i = 0; i < seeds.count; i++) {
    const column = cellAlong(i, 0) + nx * cellAlong(i, 2);
    if (places[column] === -1) places[column] = columns++;
  }
  const load = new Float32Array(columns * ny);
  const cellOf = (i: number) =>
    places[cellAlong(i, 0) + nx * cellAlong(i, 2)]! * ny + cellAlong(i, 1);
  const density = materials.map((material) => material.density / 1000);
  for (let i = 0; i < seeds.count; i++) load[cellOf(i)]! += density[seeds.materials[i]!]!;

  // From here on, `load` is the mass from the top of the tank down to the middle of each cell.
  for (let column = 0; column < columns; column++) {
    let above = 0;
    for (let y = ny - 1; y >= 0; y--) {
      const own = load[column * ny + y]!;
      load[column * ny + y] = above + own / 2;
      above += own;
    }
  }

  const shear = stiffness * SHEAR_SHARE;
  for (let i = 0; i < seeds.count; i++) {
    const material = materials[seeds.materials[i]!]!;
    const y = (seeds.positions[i * 3 + 1]! - tankOrigin[1]) / cellSize;
    const cell = cellOf(i);
    const local = y - Math.floor(y) - 0.5;
    const own = PARTICLES_PER_CELL * (material.density / 1000);
    const pressure = (Math.max(load[cell]! - local * own, 0) * pull) / own;
    // Sideways pressure of soil at rest (Jaky).
    const sideways = pressure * (1 - Math.sin((material.friction * Math.PI) / 180));
    const trace = -(pressure + 2 * sideways) / (5 * shear);
    const horizontal = (-sideways - shear * trace) / (2 * shear);
    strain[i * 3] = horizontal;
    strain[i * 3 + 1] = (-pressure - shear * trace) / (2 * shear);
    strain[i * 3 + 2] = horizontal;
  }
  return strain;
}
