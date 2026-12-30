import type { Mesh, Vec3 } from 'webgpu-solids-physics';
import type { BoatModel } from 'webgpu-water-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import { clamp01, mix } from '../shared/shapes';
import { drawCatamaranTop } from './catamaran';
import { drawFrigateTop } from './frigate';

/**
 * Draws the boats of the water engine as meshes, which can be seen from any distance. The outline of the
 * hull is that of `hullSection` in its collider.wgsl, so what one sees is what the water feels.
 */
export interface HullLooks {
  readonly model: BoatModel;
  /** Length, height from the keel to the roof, and width in metres. */
  readonly size: Vec3;
  readonly paint: string;
  /** Height of the waterline from the middle, in half heights. */
  readonly waterline: number;
  /** Rows of containers from stern to bow, each as many tiers high. */
  readonly bays?: readonly number[];
  /** Draws a warship on the hull instead of what the model has there. */
  readonly isFrigate?: boolean;
}

interface HullFinish {
  readonly paint: Finish;
  readonly below: Finish;
  readonly line: Finish;
  readonly rail: Finish;
  readonly deck: Finish;
}

const RAIL: Finish = ['#6b4a30', 0.15];
const BELOW: Finish = ['#7d2a20', 0.2];
const LINE: Finish = ['#e9e6dc', 0.3];
const DECK: Finish = ['#a5835c', 0.12];
const STEEL_DECK: Finish = ['#59625f', 0.2];
const WHITE: Finish = ['#ece9e0', 0.35];
const GLASS: Finish = ['#1d2b34', 1];
const ROOF: Finish = ['#a4a8a5', 0.3];
const ORANGE: Finish = ['#cb8a24', 0.35];
const BLACK: Finish = ['#1f2123', 0.2];
const METAL: Finish = ['#3c4043', 0.5];
const LIFEBUOY: Finish = ['#d8492a', 0.3];
const CONTAINERS: readonly Finish[] = [
  ['#a8442f', 0.2],
  ['#2d6489', 0.2],
  ['#c28a2c', 0.2],
  ['#3f7a5b', 0.2],
  ['#bcb9ae', 0.2],
  ['#7a4a77', 0.2],
];

const NAVY = {
  below: ['#5c2723', 0.2],
  line: ['#23272a', 0.3],
  deck: ['#565d62', 0.15],
} as const satisfies Record<string, Finish>;

const RACING = {
  below: ['#e9e6dc', 0.4],
  line: ['#1f2123', 0.4],
  deck: ['#33373b', 0.2],
} as const satisfies Record<string, Finish>;

/** Both hulls of a catamaran: half the width of each, and how far out they are, in half widths. */
const TWIN = { width: 0.24, offset: 0.76 } as const;

const STATIONS = 30;
/** Height of the wall around the deck, and its thickness, in half heights and half widths. */
const RAIL_HEIGHT = 0.2;
const RAIL_WIDTH = 0.07;

export function drawBoat(looks: HullLooks): Mesh {
  const { model, size, waterline, bays } = looks;
  const mesh = new MeshBuilder();
  const [ex, ey, ez] = [size[0] / 2, size[1] / 2, size[2] / 2];
  const floor = model === 'dinghy' ? 0.35 : 0;
  const paint: Finish = [looks.paint, 0.4];
  if (looks.isFrigate) {
    drawHull(mesh, [ex, ey, ez], waterline, floor, { ...NAVY, paint, rail: paint });
    drawFrigateTop(mesh, [ex, ey, ez], deckAt(0) * ey);
    return mesh.build();
  }
  if (model === 'catamaran') {
    const hull = new MeshBuilder();
    drawHull(hull, [ex, ey, TWIN.width * ez], waterline, 0, { ...RACING, paint, rail: paint });
    for (const side of [-1, 1]) mesh.add(hull.build(), [0, 0, side * TWIN.offset * ez]);
    drawCatamaranTop(mesh, [ex, ey, ez], paint);
    return mesh.build();
  }
  const deck = bays ? STEEL_DECK : DECK;
  drawHull(mesh, [ex, ey, ez], waterline, floor, {
    paint,
    below: BELOW,
    line: LINE,
    rail: RAIL,
    deck,
  });

  /** A box in shares of half the size of the boat. */
  const box = ([x, y, z]: Vec3, [w, h, d]: Vec3, finish: Finish) =>
    mesh.box([x * ex, y * ey, z * ez], [2 * w * ex, 2 * h * ey, 2 * d * ez], finish);
  const pole = (x: number, from: number, to: number, radius: number, finish: Finish) =>
    mesh.cylinder([x * ex, from * ey, 0], [x * ex, to * ey, 0], radius, finish, 14);

  if (model === 'dinghy') {
    box([0.3, 0.06, 0], [0.07, 0.035, 0.8], DECK);
    box([-0.3, 0.06, 0], [0.07, 0.035, 0.84], DECK);
    box([-0.89, 0.42, 0], [0.08, 0.22, 0.15], METAL);
    box([-0.7, 0.42, 0], [0.14, 0.025, 0.02], METAL);
  } else if (model === 'workboat') {
    box([-0.3, 0.42, 0], [0.25, 0.46, 0.48], WHITE);
    for (const x of [-0.44, -0.3, -0.16]) box([x, 0.58, 0], [0.052, 0.14, 0.487], GLASS);
    for (const z of [-0.3, 0, 0.3]) box([-0.3, 0.58, z], [0.254, 0.14, 0.12], GLASS);
    box([-0.28, 0.92, 0], [0.32, 0.045, 0.58], ROOF);
    box([0.32, 0.12, 0], [0.11, 0.12, 0.26], ROOF);
    pole(-0.68, 0.03, 0.68, 0.2 * ez, ORANGE);
    pole(-0.68, 0.68, 0.87, 0.2 * ez, BLACK);
    pole(-0.34, 0.92, 1.88, 0.045 * ey, METAL);
    box([-0.34, 1.55, 0], [0.012, 0.03, 0.36], METAL);
    for (const side of [-1, 1]) {
      const at = (depth: number): Vec3 => [-0.5 * ex, 0.25 * ey, side * (0.48 * ez + depth)];
      mesh.cylinder(at(0), at(0.1), 0.19 * ey, LIFEBUOY, 20);
      mesh.cylinder(at(0), at(0.11), 0.09 * ey, WHITE, 16);
    }
  } else {
    drawFreight(mesh, [ex, ey, ez], bays ?? [2, 2, 1, 2]);
    box([-0.7, 0.42, 0], [0.15, 0.46, 0.56], WHITE);
    const isLarge = bays !== undefined;
    const decks = isLarge ? [0.28, 0.5, 0.72] : [0.68];
    for (const y of decks) {
      const height = isLarge ? 0.055 : 0.1;
      for (const z of [-0.42, -0.21, 0, 0.21, 0.42]) {
        box([-0.7, y, z], [0.153, height, 0.075], GLASS);
      }
      for (const x of [-0.8, -0.7, -0.6]) box([x, y, 0], [0.036, height, 0.567], GLASS);
    }
    box([-0.69, 0.91, 0], [0.17, 0.04, 0.78], ROOF);
    pole(-0.76, 0.9, 1.16, 0.15 * ez, ORANGE);
    pole(-0.76, 1.16, 1.28, 0.15 * ez, BLACK);
    pole(-0.6, 0.9, 1.5, 0.03 * ey, METAL);
    box([-0.6, 1.4, 0], [0.01, 0.03, 0.28], METAL);
    pole(0.8, 0.1, 0.9, 0.03 * ey, METAL);
  }
  return mesh.build();
}

/** Containers on the deck, in the same place as the block that the water feels. */
function drawFreight(mesh: MeshBuilder, [ex, ey, ez]: Vec3, bays: readonly number[]): void {
  const [from, to] = [-0.44, 0.52];
  const most = Math.max(...bays);
  const rows = Math.max(Math.round((1.2 * ez) / 1.25), 3);
  const [length, height, width] = [
    ((to - from) * ex) / bays.length,
    (0.48 * ey) / most,
    (1.2 * ez) / rows,
  ];
  bays.forEach((tiers, bay) => {
    const x = from * ex + (bay + 0.5) * length;
    for (let tier = 0; tier < tiers; tier++) {
      for (let row = 0; row < rows; row++) {
        const finish = CONTAINERS[(bay * 5 + row * 2 + tier * 7 + ((bay * row) % 3)) % 6]!;
        const z = (row + 0.5) * width - 0.6 * ez;
        const y = (tier + 0.5) * height;
        mesh.box([x, y, z], [length * 0.95, height * 0.96, width * 0.95], finish);
      }
    }
  });
}

/** Half the width at `u` from stern to bow, -1 to 1, and `y` in half heights, relative to the widest. */
function fullness(u: number, y: number): number {
  const rise = clamp01((y + 1) / 1.2);
  const [bow, stern] = [clamp01(u), clamp01(-u)];
  const outline = 1 - bow * bow * mix(1, bow, 0.4) - 0.18 * stern * stern;
  const round = 1 - (1 - rise) ** 2;
  return outline * mix(mix(0.4, 1, round), mix(0.1, 1, rise), bow);
}

/** Share of the box around a boat that is in its hull and below the height `top` in half heights. */
export function shareBelow(top: number, model: BoatModel): number {
  const [stations, levels] = [60, 40];
  const step = (top + 1) / levels;
  let sum = 0;
  for (let i = 0; i < stations; i++) {
    for (let j = 0; j < levels; j++) {
      const y = -1 + (j + 0.5) * step;
      const x = (2 * (i + 0.5)) / stations - 1;
      sum += fullness(x / mix(0.8, 1, clamp01((y + 1) / 1.2)), y);
    }
  }
  const hulls = model === 'catamaran' ? 2 * TWIN.width : 1;
  return (hulls * sum * step) / (2 * stations);
}

/** Height of the deck in half heights, which rises towards both ends. */
const deckAt = (u: number) => 0.02 + 0.3 * Math.max(u, 0) ** 2 + 0.08 * Math.max(-u, 0) ** 2;

function drawHull(
  mesh: MeshBuilder,
  [ex, ey, ez]: Vec3,
  waterline: number,
  floor: number,
  finishes: HullFinish,
): void {
  const { paint, below: bottom, line, rail } = finishes;
  const at = (u: number, y: number, side: number, inset = 0): Vec3 => {
    const along = u * ex * mix(0.8, 1, clamp01((y + 1) / 1.2));
    return [along, y * ey, side * Math.max(ez * fullness(u, y) - inset, 0)];
  };
  const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, isFlipped: boolean, finish: Finish) =>
    mesh.face(isFlipped ? [d, c, b, a] : [a, b, c, d], finish);

  const lineTop = waterline + 0.12;
  const wall = RAIL_WIDTH * ez;
  const levels = (u: number) => {
    const top = deckAt(u) + RAIL_HEIGHT;
    const low = [-1, -0.88, -0.74].filter((y) => y < waterline - 0.04);
    const high = [0.33, 0.66].map((t) => mix(lineTop, top - 0.07, t));
    return [...low, waterline, lineTop, ...high, top - 0.07, top];
  };
  const below = levels(0).indexOf(waterline);
  const finishOf = (level: number, count: number) => {
    if (level < below) return bottom;
    if (level === below) return line;
    return level === count - 2 ? rail : paint;
  };
  for (let i = 0; i < STATIONS; i++) {
    // Closer together at the bow, where the outline bends.
    const [a, b] = [i, i + 1].map((n) => 1 - 2 * (1 - n / STATIONS) ** 1.25) as [number, number];
    const [ya, yb] = [levels(a), levels(b)];
    for (const side of [1, -1]) {
      const flip = side < 0;
      for (let level = 0; level + 1 < ya.length; level++) {
        quad(
          at(a, ya[level]!, side),
          at(b, yb[level]!, side),
          at(b, yb[level + 1]!, side),
          at(a, ya[level + 1]!, side),
          flip,
          finishOf(level, ya.length),
        );
      }
      const [topA, topB] = [ya.at(-1)!, yb.at(-1)!];
      const [deckA, deckB] = [deckAt(a) - floor, deckAt(b) - floor];
      quad(
        at(a, topA, side),
        at(b, topB, side),
        at(b, topB, side, wall),
        at(a, topA, side, wall),
        flip,
        rail,
      );
      // The inside of that wall, and half of the deck.
      const inner = (u: number, y: number): Vec3 => {
        const [x, , z] = at(u, Math.max(y, deckAt(u)), side, wall);
        return [x, y * ey, z];
      };
      quad(inner(a, topA), inner(b, topB), inner(b, deckB), inner(a, deckA), flip, paint);
      const middle = (u: number, y: number): Vec3 => [at(u, y, 0)[0], y * ey, 0];
      quad(
        inner(a, deckA),
        inner(b, deckB),
        middle(b, deckB),
        middle(a, deckA),
        flip,
        finishes.deck,
      );
      quad(at(b, -1, side), at(a, -1, side), middle(a, -1), middle(b, -1), flip, bottom);
    }
  }
  // The flat stern, outside and inside.
  const stern = levels(-1);
  for (let level = 0; level + 1 < stern.length; level++) {
    const [low, high] = [stern[level]!, stern[level + 1]!];
    const finish = finishOf(level, stern.length);
    mesh.face([at(-1, low, -1), at(-1, low, 1), at(-1, high, 1), at(-1, high, -1)], finish);
  }
  const top = stern.at(-1)!;
  const deck = deckAt(-1) - floor;
  const z = ez * fullness(-1, top) - 0.02;
  mesh.box(
    [-ex + wall / 2, ((top + deck) / 2) * ey, 0],
    [wall, (top - deck) * ey - 0.01, 2 * z],
    paint,
  );
}

const HOPPER_PAINT: Finish = ['#2f5d50', 0.3];
const HOPPER_RIB: Finish = ['#24493f', 0.3];
const HOLD: Finish = ['#5b5f63', 0.3];
const YELLOW: Finish = ['#e0ab2d', 0.3];

/** A long open box with a wheelhouse on a gantry over its stern. `wall` is how thick its sides are. */
export function drawHopper([length, height, width]: Vec3, wall: number, cabin: CabinPlace): Mesh {
  const mesh = new MeshBuilder();
  const [w, h, d] = [length / 2, height / 2, width / 2];
  mesh.box([0, -h + wall / 2, 0], [length, wall, width], HOLD);
  for (const side of [-1, 1]) {
    mesh.box([side * (w - wall / 2), 0, 0], [wall, height, width], HOPPER_PAINT);
    mesh.box([0, 0, side * (d - wall / 2)], [length, height, wall], HOPPER_PAINT);
    mesh.box([0, -h * 0.62, side * (d + 0.02)], [length + 0.04, height * 0.36, 0.05], BELOW);
    for (let x = -w + 0.5; x < w; x += 1) {
      mesh.box([x, 0.12 * h, side * (d + 0.05)], [0.16, height * 0.74, 0.12], HOPPER_RIB);
    }
    mesh.box([side * (w - wall / 2), h + 0.05, 0], [wall + 0.14, 0.12, width + 0.16], YELLOW);
    mesh.box([0, h + 0.05, side * (d - wall / 2)], [length + 0.14, 0.12, wall + 0.14], YELLOW);
    for (const x of [-w + 0.8, -w * 0.4, w * 0.2, w - 0.8]) {
      const z = side * (d - wall / 2);
      mesh.cylinder([x, h, z], [x, h + 0.45, z], 0.13, METAL, 10);
    }
    for (const x of [cabin.x - cabin.length / 2 + 0.2, cabin.x + cabin.length / 2 - 0.2]) {
      const z = side * (d - wall / 2);
      mesh.cylinder([x, h, z], [x, cabin.from, z], 0.1, WHITE, 8);
    }
  }
  const middle = (cabin.from + cabin.to) / 2;
  const tall = cabin.to - cabin.from;
  mesh.box([cabin.x, cabin.from, 0], [cabin.length + 0.6, 0.16, width], METAL);
  mesh.box([cabin.x, middle, 0], [cabin.length, tall, width * 0.55], WHITE);
  mesh.box([cabin.x, middle + 0.3, 0], [cabin.length + 0.05, 0.8, width * 0.48], GLASS);
  mesh.box([cabin.x, middle + 0.3, 0], [cabin.length - 0.5, 0.8, width * 0.55 + 0.05], GLASS);
  mesh.box([cabin.x, cabin.to + 0.07, 0], [cabin.length + 0.5, 0.16, width * 0.62], HOPPER_PAINT);
  mesh.cylinder([cabin.x - 0.6, cabin.to, 1], [cabin.x - 0.6, cabin.to + 1.2, 1], 0.18, METAL, 12);
  mesh.cylinder([cabin.x, cabin.to, -0.8], [cabin.x, cabin.to + 1.8, -0.8], 0.05, WHITE, 6);
  return mesh.build();
}

export interface CabinPlace {
  readonly x: number;
  readonly from: number;
  readonly to: number;
  readonly length: number;
}
