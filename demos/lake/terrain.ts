import type { Fill } from 'webgpu-solids-physics';
import type { Grains } from 'webgpu-solids-physics/water';
import {
  bedrock,
  FIELDS,
  groundLevel,
  LAKE,
  LAKE_SOILS,
  LAYERS,
  materialAt,
  TANK,
  WATER_LEVEL,
} from './landscape';

/** Metres along each side of a square of the map, and of a step in height. */
const SQUARE = 0.25;
const STEP = 0.02;
const [COLUMNS, ROWS] = [TANK.width / SQUARE, TANK.depth / SQUARE];
const SQUARES = COLUMNS * ROWS;
/** Metres without any grain, above which they lie in a bucket or on a truck. */
const GAP = 0.45;
/** Metres that the ground may differ from how it was before that counts as a change. */
const UNEVEN = 0.1;

/** The ground at one moment: what was dug away, and where it lies now. */
export interface Terrain {
  /** Of the surface above the untouched ground, in steps, for each square. */
  readonly rise: Int8Array;
  /** What is on top, as an index into the soils of the lake. */
  readonly top: Uint8Array;
}

const SOIL_NAMES = Object.keys(LAKE_SOILS);

const middleOf = (square: number): readonly [x: number, z: number] => [
  ((square % COLUMNS) + 0.5) * SQUARE - TANK.width / 2,
  (Math.floor(square / COLUMNS) + 0.5) * SQUARE - TANK.depth / 2,
];

/** Works out a map from the grains. It leaves out what machines carry. */
export function mapGrains({ positions, materials, names }: Grains): Terrain {
  const columns: number[][] = Array.from({ length: SQUARES }, () => []);
  for (let i = 0; i < materials.length; i++) {
    const column = Math.floor((positions[i * 3]! + TANK.width / 2) / SQUARE);
    const row = Math.floor((positions[i * 3 + 2]! + TANK.depth / 2) / SQUARE);
    if (column < 0 || column >= COLUMNS || row < 0 || row >= ROWS) continue;
    columns[row * COLUMNS + column]!.push(i);
  }
  const heightOf = (grain: number) => positions[grain * 3 + 1]!;
  const soils = names.map((name) => SOIL_NAMES.indexOf(name));

  const surface = columns.map((grains, square) => {
    let { height } = bedrock(...middleOf(square));
    let highest: number | null = null;
    grains.sort((a, b) => heightOf(a) - heightOf(b));
    for (const grain of grains) {
      if (heightOf(grain) - height > GAP) break;
      height = heightOf(grain);
      highest = grain;
    }
    return { change: height - groundLevel(...middleOf(square)), highest };
  });
  // The middle of the highest grain is a bit below the surface. Most of the ground is still untouched,
  // which shows how much.
  const usual = surface.filter(({ highest }) => highest !== null).map(({ change }) => change);
  const below = usual.sort((a, b) => a - b)[Math.floor(usual.length / 2)] ?? 0;

  const rise = new Int8Array(SQUARES);
  const top = new Uint8Array(SQUARES);
  surface.forEach(({ change, highest }, square) => {
    top[square] = Math.max(SOIL_NAMES.indexOf(materialAt(...middleOf(square))), 0);
    const real = highest === null ? change : change - Math.max(Math.min(below, 0), -UNEVEN);
    if (Math.abs(real) < UNEVEN) return;
    rise[square] = Math.max(Math.min(Math.round(real / STEP), 127), -127);
    const soil = highest === null ? -1 : (soils[materials[highest]!] ?? -1);
    if (soil !== -1) top[square] = soil;
  });
  return { rise, top };
}

/** Everything that depends on the ground when the lake starts. */
export interface Ground {
  readonly layers: readonly Fill[];
  /** Whether there is a way for the water to get there. */
  readonly isWet: (x: number, z: number) => boolean;
}

export const UNTOUCHED: Ground = { layers: LAYERS, isWet: () => true };

export function groundFrom({ rise, top }: Terrain): Ground {
  const squareAt = (x: number, z: number) => {
    const column = Math.floor((x + TANK.width / 2) / SQUARE);
    const row = Math.floor((z + TANK.depth / 2) / SQUARE);
    const inside = (value: number, count: number) => Math.min(Math.max(value, 0), count - 1);
    return inside(row, ROWS) * COLUMNS + inside(column, COLUMNS);
  };
  // Between the middles of the squares it goes up and down evenly.
  const riseAt = (x: number, z: number) => {
    const [u, v] = [(x + TANK.width / 2) / SQUARE - 0.5, (z + TANK.depth / 2) / SQUARE - 0.5];
    const [column, row] = [Math.floor(u), Math.floor(v)];
    let sum = 0;
    for (const [dx, dz] of [
      [0, 0],
      [1, 0],
      [0, 1],
      [1, 1],
    ] as const) {
      const share = Math.abs(1 - dx - (u - column)) * Math.abs(1 - dz - (v - row));
      const [i, k] = [
        Math.max(Math.min(column + dx, COLUMNS - 1), 0),
        Math.max(Math.min(row + dz, ROWS - 1), 0),
      ];
      sum += rise[k * COLUMNS + i]! * share;
    }
    return sum * STEP;
  };

  const dug = FIELDS.map((material): Fill => ({
    material,
    height: (x, z) =>
      materialAt(x, z) === material ? groundLevel(x, z) + Math.min(riseAt(x, z), 0) : 0,
  }));
  const heaps = SOIL_NAMES.filter((_, soil) =>
    top.some((one, i) => one === soil && rise[i]! > 0),
  ).map((material): Fill => ({
    material,
    // The small gap keeps the ground below from counting as part of it, so all of it is loose.
    base: (x, z) => groundLevel(x, z) + 0.002,
    height: (x, z) =>
      SOIL_NAMES[top[squareAt(x, z)]!] === material ? groundLevel(x, z) + riseAt(x, z) : 0,
  }));

  const wet = floodFrom(squareAt(LAKE.x, LAKE.z), (square) => {
    const [x, z] = middleOf(square);
    return groundLevel(x, z) + rise[square]! * STEP < WATER_LEVEL;
  });
  return { layers: [...dug, ...heaps], isWet: (x, z) => wet[squareAt(x, z)] === 1 };
}

/** All squares that can be reached from the first one. */
function floodFrom(start: number, isOpen: (square: number) => boolean): Uint8Array {
  const reached = new Uint8Array(SQUARES);
  const next = [start];
  reached[start] = 1;
  while (next.length > 0) {
    const square = next.pop()!;
    const column = square % COLUMNS;
    const neighbours = [square - COLUMNS, square + COLUMNS];
    if (column > 0) neighbours.push(square - 1);
    if (column < COLUMNS - 1) neighbours.push(square + 1);
    for (const other of neighbours) {
      if (other < 0 || other >= SQUARES || reached[other] === 1 || !isOpen(other)) continue;
      reached[other] = 1;
      next.push(other);
    }
  }
  return reached;
}

/** Small enough to send, since most of the ground is as it was. */
export async function pack({ rise, top }: Terrain): Promise<Uint8Array> {
  const data = new Uint8Array(2 * SQUARES);
  data.set(new Uint8Array(rise.buffer, rise.byteOffset, SQUARES));
  data.set(top, SQUARES);
  const packed = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(packed).arrayBuffer());
}

/** Null if it is not a map of this lake. Never unpacks more than one. */
export async function unpack(data: Uint8Array): Promise<Terrain | null> {
  const packed = new Blob([new Uint8Array(data)]).stream();
  const reader = packed.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const all = new Uint8Array(2 * SQUARES);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > all.length) {
        await reader.cancel();
        return null;
      }
      all.set(value, size);
      size += value.length;
    }
  } catch {
    return null;
  }
  const top = all.subarray(SQUARES);
  if (size !== all.length || top.some((soil) => soil >= SOIL_NAMES.length)) return null;
  return { rise: new Int8Array(all.buffer, 0, SQUARES), top };
}
