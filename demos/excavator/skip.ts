import type { BoxCollider, Model, Vec3 } from 'webgpu-solids-physics';
import { MeshBuilder, type Finish } from './mesh-builder';

export interface Box {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** Something that steel parts cannot go through. */
export interface Obstacle extends Box {
  readonly walls: readonly Box[];
  /** Turns a place in the world into one next to the boxes, for obstacles that move. */
  toLocal?(point: Vec3): Vec3;
}

const PAINT: Finish = ['#2f6f5e', 0.25];
const EDGE: Finish = ['#24574a', 0.3];
/** At least two grid cells. In thinner walls some of the grid gets pushed out of the wrong side. */
const THICKNESS = 0.34;
const DRAWN = 0.2;
/** It stands on skids, so the ground does not push on the floor and upset the scale. */
const CLEARANCE = 0.3;
/** Seconds for the ground to settle before the scale is set to zero. */
const TARE_DELAY = 1;

/** An open container that weighs what is in it. */
export class Skip implements Obstacle {
  readonly min: Vec3;
  readonly max: Vec3;
  readonly walls: readonly Box[];
  readonly colliders: readonly BoxCollider[];
  readonly model: Model;
  #time = 0;
  #tare = 0;
  #smooth = 0;

  /** `position` is the ground below its middle, and `size` the room inside. */
  constructor([x, ground, z]: Vec3, [width, height, depth]: Vec3) {
    const y = ground + CLEARANCE;
    const t = THICKNESS;
    const [w, d] = [width / 2 + t, depth / 2 + t];
    this.min = [x - w, y, z - d];
    this.max = [x + w, y + height + t, z + d];
    const top = y + height + t;
    this.walls = [
      { min: [x - w, y, z - d], max: [x + w, y + t, z + d] },
      { min: [x - w, y, z - d], max: [x - w + t, top, z + d] },
      { min: [x + w - t, y, z - d], max: [x + w, top, z + d] },
      { min: [x - w, y, z - d], max: [x + w, top, z - d + t] },
      { min: [x - w, y, z + d - t], max: [x + w, top, z + d] },
    ];
    this.colliders = this.walls.map(({ min, max }) => ({
      shape: 'box',
      position: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
      size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]],
      visible: false,
      measureLoad: true,
      friction: 0.4,
    }));
    this.model = { mesh: drawSkip(width, height + t, depth), position: [x, y, z] };
  }

  /** What is in it, in kg. */
  get weight(): number {
    return this.#smooth;
  }

  reset(): void {
    this.#time = this.#tare = this.#smooth = 0;
  }

  update(elapsed: number): void {
    this.#time += elapsed;
    const force = this.colliders.reduce((sum, { load }) => sum - (load?.force[1] ?? 0), 0);
    if (this.#time < TARE_DELAY) this.#tare = force;
    const weight = Math.max((force - this.#tare) / 9.81, 0);
    this.#smooth += (weight - this.#smooth) * (1 - Math.exp(-elapsed / 0.4));
  }
}

function drawSkip(width: number, height: number, depth: number) {
  const mesh = new MeshBuilder();
  const t = DRAWN;
  const [w, d] = [width / 2 + t, depth / 2 + t];
  mesh.box([0, THICKNESS / 2, 0], [2 * w, THICKNESS, 2 * d], PAINT);
  for (const side of [-1, 1]) {
    mesh.box([0, -CLEARANCE / 2, side * d * 0.6], [2 * w, CLEARANCE, 0.14], EDGE);
    mesh.box([side * (w - t / 2), height / 2, 0], [t, height, 2 * d], PAINT);
    mesh.box([0, height / 2, side * (d - t / 2)], [2 * w, height, t], PAINT);
    mesh.box([side * w, height, 0], [0.16, 0.12, 2 * d + 0.16], EDGE);
    mesh.box([0, height, side * d], [2 * w + 0.16, 0.12, 0.16], EDGE);
    for (let i = 0; i < 5; i++) {
      const x = -w + 0.3 + (i * (2 * w - 0.6)) / 4;
      mesh.box([x, height / 2, side * (d + 0.04)], [0.1, height, 0.1], EDGE);
    }
    for (const z of [-0.6, 0, 0.6]) {
      mesh.box([side * (w + 0.04), height / 2, z], [0.1, height, 0.1], EDGE);
    }
  }
  return mesh.build();
}
