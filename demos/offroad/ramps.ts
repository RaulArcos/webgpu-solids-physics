import type { Mesh, Model } from 'webgpu-solids-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import type { Place } from '../shared/shapes';

/** A wooden thing to drive on. Its corners are on whole or half metres, like the points of the ground. */
export interface Ramp {
  readonly min: Place;
  readonly max: Place;
  /** Metres above the ground around it, for a place counted from `min`. */
  readonly rise: (along: number, across: number) => number;
}

/** Metres between two points of the ground. */
const STEP = 0.5;
/** Metres that the wood is above what the wheels stand on, so that neither shows through the other. */
const LAID = 0.05;
/** Metres that the sides go down into the ground. */
const FOOT = 1.2;

const PLANKS: readonly Finish[] = [
  ['#b58a58', 0.12],
  ['#a97d4c', 0.12],
  ['#bd9463', 0.12],
];
const SIDE: Finish = ['#7d5a36', 0.1];
const POST: Finish = ['#5f452b', 0.1];

/**
 * Curves up for the first part and goes on straight, `height` metres over `length`. With a curve up to its end,
 * the rear springs would throw the tail up when the front wheels are already in the air.
 */
export const kicker = (length: number, height: number) => (along: number) => {
  const share = Math.min(Math.max(along / length, 0), 1);
  const curved = 0.5;
  const slope = height / (1 - curved / 2);
  return slope * (share < curved ? share ** 2 / (2 * curved) : share - curved / 2);
};

/** Down to the ground again, straight. */
export const landing = (length: number, height: number) => (along: number) =>
  height * Math.min(Math.max(1 - along / length, 0), 1);

/**
 * For fast jumps: steep where one comes down, and more and more level until it is `end` metres high. Any edge would
 * throw a car up again whose springs are all the way in.
 */
export const runout = (length: number, height: number, end: number) => (along: number) =>
  end + (height - end) * Math.min(Math.max(1 - along / length, 0), 1) ** 2;

/** Part of a circle that starts level: how high it is so many metres on, no further than `reach`. */
export function bowl(radius: number, reach: number) {
  return (out: number) => {
    const x = Math.min(Math.max(out, 0), reach);
    return radius - Math.sqrt(radius ** 2 - x ** 2);
  };
}

/** Wooden ramps on level ground of the height `base`. The wheels stand on the same shape that one sees. */
export class Ramps {
  readonly models: readonly Model[];
  readonly #all: readonly Ramp[];
  readonly #base: number;

  constructor(all: readonly Ramp[], base: number) {
    this.#all = all;
    this.#base = base;
    this.models = all.map((ramp) => ({
      mesh: drawRamp(ramp),
      position: [ramp.min[0], base, ramp.min[1]],
    }));
  }

  /**
   * Height of the wood at a place, or null where there is none. The outermost half metre is left out, because
   * the ground slopes down to its next point there. From outside, the sides of the ramp hide that.
   */
  heightAt(x: number, z: number): number | null {
    for (const { min, max, rise } of this.#all) {
      if (x < min[0] + STEP || x > max[0] - STEP || z < min[1] + STEP || z > max[1] - STEP)
        continue;
      return this.#base + rise(x - min[0], z - min[1]);
    }
    return null;
  }
}

function drawRamp({ min, max, rise }: Ramp): Mesh {
  const mesh = new MeshBuilder();
  const [length, width] = [max[0] - min[0], max[1] - min[1]];
  const [rows, columns] = [Math.round(length / STEP), Math.round(width / STEP)];
  const top = (i: number, j: number) => rise(i * STEP, j * STEP) + LAID;
  const at = (i: number, j: number, y = top(i, j)) => [i * STEP, y, j * STEP] as const;
  for (let i = 0; i < rows; i++) {
    const plank = PLANKS[(i * 5) % PLANKS.length]!;
    for (let j = 0; j < columns; j++) {
      mesh.face([at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j)], plank);
    }
    mesh.face([at(i, 0, -FOOT), at(i, 0), at(i + 1, 0), at(i + 1, 0, -FOOT)], SIDE);
    const j = columns;
    mesh.face([at(i, j, -FOOT), at(i + 1, j, -FOOT), at(i + 1, j), at(i, j)], SIDE);
  }
  for (let j = 0; j < columns; j++) {
    mesh.face([at(0, j, -FOOT), at(0, j + 1, -FOOT), at(0, j + 1), at(0, j)], SIDE);
    const i = rows;
    mesh.face([at(i, j, -FOOT), at(i, j), at(i, j + 1), at(i, j + 1, -FOOT)], SIDE);
  }
  // Posts along the sides, where it is high enough to need them.
  for (const j of [0, columns]) {
    for (let i = 0; i <= rows; i += 4) {
      const height = top(i, j);
      if (height < 0.4) continue;
      const z = j * STEP + (j === 0 ? -0.05 : 0.05);
      mesh.box([i * STEP, (height - FOOT) / 2, z], [0.14, height + FOOT, 0.1], POST);
    }
  }
  return mesh.build();
}
