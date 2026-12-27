import {
  rotateVector,
  rotationAround,
  type Mesh,
  type Model,
  type Vec3,
} from 'webgpu-solids-physics';
import { drawContainer, drawLighthouse, drawPalm } from '../coast/scenery';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import type { Obstacle } from '../excavator/skip';
import {
  LIGHTHOUSE,
  MAP,
  QUARRY,
  QUAY,
  SEA_LEVEL,
  siteAt,
  surface,
  TRUCK_START,
  besideRoad,
  PIT,
} from './island';
import { createRandom, toRectangle, type Place } from './shapes';

const CONCRETE: Finish = ['#a9a79f', 0.05];
const EDGE: Finish = ['#c9c5b8', 0.05];
const RUBBER: Finish = ['#232425', 0.1];
const IRON: Finish = ['#35393c', 0.3];
const WHITE: Finish = ['#efece4', 0.25];
const GLASS: Finish = ['#2b3f4c', 0.9];
const CRANE: Finish = ['#2d6fa3', 0.35];
const BARK: Finish = ['#6a5240', 0.05];

/** Metres along each side of an area whose still things are drawn together. */
const TILE = 36;

/** Puts copies of meshes together, area by area, so that hundreds of them cost only a few draws. */
class Merger {
  readonly #tiles = new Map<string, { mesh: Mesh; at: Vec3; turn: number; size: number }[]>();

  add(mesh: Mesh, at: Vec3, turn = 0, size = 1): void {
    const key = `${Math.floor(at[0] / TILE)},${Math.floor(at[2] / TILE)}`;
    const known = this.#tiles.get(key);
    const part = { mesh, at, turn, size };
    if (known) known.push(part);
    else this.#tiles.set(key, [part]);
  }

  build(): Model[] {
    return [...this.#tiles.values()].map((parts) => {
      const total = parts.reduce((sum, { mesh }) => sum + mesh.positions.length / 3, 0);
      const positions = new Float32Array(total * 3);
      const normals = new Float32Array(total * 3);
      const colors = new Float32Array(total * 4);
      const middle = parts[0]!.at;
      let start = 0;
      for (const { mesh, at, turn, size } of parts) {
        const rotation = rotationAround([0, 1, 0], turn);
        for (let i = 0; i < mesh.positions.length; i += 3) {
          const [x, y, z] = mesh.positions.subarray(i, i + 3);
          const place = rotateVector(rotation, [x! * size, y! * size, z! * size]);
          const [nx, ny, nz] = mesh.normals.subarray(i, i + 3);
          for (let axis = 0; axis < 3; axis++) {
            positions[start * 3 + i + axis] = place[axis]! + at[axis]! - middle[axis]!;
          }
          normals.set(rotateVector(rotation, [nx!, ny!, nz!]), start * 3 + i);
        }
        colors.set(mesh.colors, start * 4);
        start += mesh.positions.length / 3;
      }
      return { mesh: { positions, normals, colors }, position: middle, still: true };
    });
  }
}

/** Something to bump into. */
function block([x, z]: Place, [width, height, depth]: Vec3, turned = false): Obstacle {
  const [w, d] = turned ? [depth / 2, width / 2] : [width / 2, depth / 2];
  const y = surface(x, z);
  const box = { min: [x - w, y - 1, z - d] as Vec3, max: [x + w, y + height, z + d] as Vec3 };
  return { ...box, walls: [box] };
}

export interface Scenery {
  /** They never move. */
  readonly models: readonly Model[];
  readonly obstacles: readonly Obstacle[];
}

export function createScenery(): Scenery {
  const merger = new Merger();
  const obstacles: Obstacle[] = [];
  addHarbour(merger, obstacles);
  addTown(merger, obstacles);
  addTrees(merger, obstacles);
  addRocks(merger);
  merger.add(
    drawLighthouse(),
    [LIGHTHOUSE[0], surface(...LIGHTHOUSE) - 0.1, LIGHTHOUSE[1]],
    0,
    1.6,
  );
  obstacles.push(block(LIGHTHOUSE, [3, 9, 3]));
  for (const place of TURBINES) merger.add(drawTower(), towerFoot(place));
  return { models: merger.build(), obstacles };
}

/** The wall in pieces, so that those out of view are not drawn. */
function addHarbour(merger: Merger, obstacles: Obstacle[]): void {
  const length = 9;
  const piece = drawQuay(length);
  for (let x = QUAY.from + length / 2; x < QUAY.to; x += length) {
    merger.add(piece, [x, 0, QUAY.z - 0.1]);
  }
  const crane = drawCrane();
  for (const x of [-22, 21]) {
    const at: Vec3 = [x, QUAY.top, -36.4];
    merger.add(crane, at);
    for (const side of [-1, 1]) obstacles.push(block([x + side * 3, -36.4], [0.9, 9, 7]));
  }
  const random = createRandom(7);
  const colors = ['#2f6f9e', '#d99a2b', '#3c8a5d', '#b4412c', '#7d8590', '#e0dccf'];
  const size: Vec3 = [6, 2.5, 2.4];
  const boxes = colors.map((color) => drawContainer(size, color));
  for (const [x, z, levels] of [
    [-34, -31, 3],
    [-34, -33.8, 2],
    [-34, -36.6, 2],
    [-14, -28.8, 1],
    [22.5, -29.2, 2],
  ] as const) {
    for (let level = 0; level < levels; level++) {
      const box = boxes[Math.floor(random() * boxes.length)]!;
      merger.add(box, [x, surface(x, z) + (level + 0.5) * size[1], z], (random() - 0.5) * 2);
    }
    obstacles.push(block([x, z], [size[0], size[1] * levels, size[2]]));
  }
}

/** Middle, size and turn of the houses in the town. */
const HOUSES: readonly (readonly [x: number, z: number, kind: number, turn: number])[] = [
  [-14, -14, 0, 0],
  [-2, -14, 1, 0],
  [20, -13, 2, 0],
  [32, -14, 0, 0],
  [45, -14, 1, 0],
  [-20, -1, 1, 90],
  [-8, -1, 2, 0],
  [3, -3, 0, 90],
  [50, 2, 2, 90],
  [62, 1, 0, 0],
  [-28, 17, 0, 0],
  [-16, 20, 1, 0],
  [-3, 21, 3, 0],
  [25, 22, 3, 90],
  [38, 23, 1, 0],
  [51, 25, 0, 0],
  [66, 24, 2, 90],
  [-18, 32, 2, 0],
  [-4, 36, 0, 90],
  [7, 42, 1, 0],
  [30, 38, 2, 0],
  [44, 40, 0, 0],
  [60, 38, 1, 90],
  [34, 50, 0, 0],
  [8, 53, 2, 0],
];

function addTown(merger: Merger, obstacles: Obstacle[]): void {
  const kinds = [
    { size: [8, 3.4, 6] as Vec3, wall: '#efe6d2', roof: '#b5533a' },
    { size: [7, 5.6, 6.4] as Vec3, wall: '#e3c9a4', roof: '#8d4a38' },
    { size: [9, 3.2, 6.6] as Vec3, wall: '#dfe5e4', roof: '#59656c' },
    { size: [9, 8.6, 9] as Vec3, wall: '#d8cfc0', roof: null },
  ];
  const meshes = kinds.map(({ size, wall, roof }) => drawHouse(size, wall, roof));
  for (const [x, z, kind, turn] of HOUSES) {
    if (besideRoad(x, z) < 5.5) continue;
    merger.add(meshes[kind]!, [x, surface(x, z) - 0.15, z], turn);
    obstacles.push(block([x, z], kinds[kind]!.size, turn === 90));
  }
  // A fence of posts around the open pit.
  const post = new MeshBuilder()
    .box([0, 0.5, 0], [0.12, 1, 0.12], ['#e06a2b', 0.2])
    .box([0, 0.85, 0], [0.14, 0.16, 0.14], WHITE)
    .build();
  for (let x = PIT.min[0]; x <= PIT.max[0]; x += 2.2) {
    merger.add(post, [x, surface(x, PIT.min[1] - 0.4), PIT.min[1] - 0.4]);
  }
}

function drawHouse([w, h, d]: Vec3, wall: string, roof: string | null): Mesh {
  const mesh = new MeshBuilder();
  const paint: Finish = [wall, 0.05];
  mesh.box([0, h / 2, 0], [w, h, d], paint);
  mesh.box([0, 0.15, 0], [w + 0.2, 0.5, d + 0.2], CONCRETE);
  const floors = Math.max(Math.round(h / 2.8), 1);
  for (let floor = 0; floor < floors; floor++) {
    const y = 1.7 + floor * 2.7;
    for (const side of [-1, 1]) {
      for (let x = -w / 2 + 1.3; x < w / 2 - 0.6; x += 1.9) {
        if (floor === 0 && side === 1 && Math.abs(x) < 1) continue;
        mesh.box([x, y, (side * d) / 2], [0.9, 1.15, 0.08], GLASS);
        mesh.box([x, y - 0.66, (side * d) / 2], [1.1, 0.1, 0.24], WHITE);
      }
      for (let z = -d / 2 + 1.5; z < d / 2 - 0.8; z += 2.2) {
        mesh.box([(side * w) / 2, y, z], [0.08, 1.15, 0.9], GLASS);
      }
    }
  }
  mesh.box([0, 1.25, d / 2], [1, 2.1, 0.14], ['#5d4634', 0.2]);
  if (roof) {
    mesh.slab(
      [
        [-w / 2 - 0.4, h - 0.1],
        [w / 2 + 0.4, h - 0.1],
        [w / 2 - 1.6, h + 1.9],
        [-w / 2 + 1.6, h + 1.9],
      ],
      -d / 2 - 0.35,
      d / 2 + 0.35,
      [roof, 0.05],
    );
    mesh.box([w / 4, h + 1.7, 0.6], [0.6, 1.2, 0.6], CONCRETE);
  } else {
    mesh.box([0, h + 0.2, 0], [w + 0.3, 0.5, d + 0.3], EDGE);
    mesh.box([-w / 5, h + 1, 0], [2.4, 1.4, 2], CONCRETE);
  }
  return mesh.build();
}

function drawQuay(length: number): Mesh {
  const mesh = new MeshBuilder();
  mesh.box([0, QUAY.top / 2 - 0.1, 0], [length, QUAY.top + 0.2, 0.8], CONCRETE);
  mesh.box([0, QUAY.top + 0.08, 0.1], [length, 0.2, 1.1], EDGE);
  for (let x = -length / 2 + 1; x < length / 2; x += 3) {
    mesh.cylinder([x, QUAY.top - 0.75, -0.52], [x, QUAY.top - 0.75, -0.3], 0.36, RUBBER);
    mesh.cylinder([x + 1.5, QUAY.top, 0], [x + 1.5, QUAY.top + 0.5, 0], 0.13, IRON, 10);
    mesh.cylinder([x + 1.5, QUAY.top + 0.5, 0], [x + 1.5, QUAY.top + 0.6, 0], 0.2, IRON, 10);
  }
  return mesh.build();
}

/** For containers: a gate on legs with a long arm over the water, towards -z. */
function drawCrane(): Mesh {
  const mesh = new MeshBuilder();
  for (const x of [-3, 3]) {
    for (const z of [-3, 3]) {
      mesh.box([x, 5, z], [0.5, 10, 0.5], CRANE);
      mesh.box([x, 0.4, z], [0.9, 0.8, 1.3], IRON);
    }
    mesh.box([x, 3.4, 0], [0.35, 0.35, 6], CRANE);
    mesh.box([x, 9.8, -3], [0.5, 0.7, 21], CRANE);
    mesh.cylinder([x, 14.5, -0.5], [x, 10, -12.5], 0.08, IRON, 6);
    mesh.cylinder([x, 14.5, -0.5], [x, 10, 6.8], 0.08, IRON, 6);
    mesh.box([x, 12.2, -0.5], [0.4, 4.8, 0.4], CRANE);
  }
  for (const z of [-13, -8, -3, 3, 7.2]) mesh.box([0, 9.8, z], [6, 0.5, 0.4], CRANE);
  mesh.box([0, 14.5, -0.5], [6.4, 0.4, 0.4], CRANE);
  mesh.box([0, 10.6, 5.4], [3.4, 1.7, 2.6], WHITE);
  mesh.box([0, 9.2, -6], [2, 0.9, 1.8], IRON);
  mesh.box([1.7, 8.4, -4.4], [1.3, 1.5, 1.4], GLASS);
  for (const x of [-0.8, 0.8]) mesh.cylinder([x, 9, -6], [x, 6.4, -6], 0.03, IRON, 5);
  mesh.box([0, 6.3, -6], [5.6, 0.24, 2.2], ['#e0a92f', 0.3]);
  return mesh.build();
}

/** A tree of a few flat faces, to be seen from afar. */
function drawPine(): Mesh {
  const mesh = new MeshBuilder();
  mesh.cylinder([0, -0.3, 0], [0, 1.4, 0], 0.17, BARK, 6);
  const sides = 8;
  for (const [y, radius, height, color] of [
    [0.9, 1.45, 1.9, '#33552f'],
    [2, 1.15, 1.7, '#3b6135'],
    [3.1, 0.8, 1.6, '#446d3a'],
  ] as const) {
    for (let i = 0; i < sides; i++) {
      const rim = (k: number): Vec3 => {
        const angle = (k / sides) * 2 * Math.PI + y;
        const r = radius * (k % 2 ? 0.86 : 1);
        return [r * Math.cos(angle), y, r * Math.sin(angle)];
      };
      const wrapped = (i + 1) % sides;
      mesh.face([rim(wrapped), rim(i), [0, y + height, 0]], [color, 0.03]);
      mesh.face([rim(i), rim(wrapped), [0, y + 0.1, 0]], [color, 0.03]);
    }
  }
  return mesh.build();
}

function drawBroadleaf(): Mesh {
  const mesh = new MeshBuilder();
  mesh.cylinder([0, -0.3, 0], [0, 2.2, 0], 0.18, BARK, 6);
  const blob = ([cx, cy, cz]: Vec3, radius: number, color: string) => {
    const [rows, sides] = [5, 8];
    const at = (row: number, side: number): Vec3 => {
      const [polar, angle] = [(row / rows) * Math.PI, ((side + row / 2) / sides) * 2 * Math.PI];
      const isPole = row === 0 || row === rows;
      const uneven = isPole ? 0 : 0.12 * Math.sin(5.3 * row + 2.7 * (side % sides));
      const lump = radius * (0.92 + uneven);
      return [
        cx + lump * Math.sin(polar) * Math.cos(angle),
        cy + lump * 0.82 * Math.cos(polar),
        cz + lump * Math.sin(polar) * Math.sin(angle),
      ];
    };
    for (let row = 0; row < rows; row++) {
      for (let side = 0; side < sides; side++) {
        const [a, b, c, d] = [
          at(row, side),
          at(row, side + 1),
          at(row + 1, side + 1),
          at(row + 1, side),
        ];
        const center: Vec3 = [cx, cy, cz];
        const smooth = [a, b, c, d].map((p) => away(p, center));
        if (row > 0) mesh.face([a, b, c], [color, 0.03], [smooth[0]!, smooth[1]!, smooth[2]!]);
        if (row < rows - 1) {
          mesh.face([a, c, d], [color, 0.03], [smooth[0]!, smooth[2]!, smooth[3]!]);
        }
      }
    }
  };
  blob([0, 3.1, 0], 1.45, '#4d7a36');
  blob([0.85, 2.6, 0.5], 1, '#567f3a');
  blob([-0.7, 2.75, -0.6], 1.05, '#446f33');
  return mesh.build();
}

const away = (a: Vec3, b: Vec3): Vec3 => {
  const [x, y, z] = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const size = Math.hypot(x, y, z) || 1;
  return [x / size, y / size, z / size];
};

const TREES = 420;

function addTrees(merger: Merger, obstacles: readonly Obstacle[]): void {
  const random = createRandom(3);
  const [pine, broadleaf, palm] = [drawPine(), drawBroadleaf(), drawPalm()];
  let planted = 0;
  for (let attempt = 0; attempt < 6000 && planted < TREES; attempt++) {
    const x = (random() - 0.5) * (MAP.width - 20);
    const z = (random() - 0.5) * (MAP.depth - 10);
    const y = surface(x, z);
    if (y < SEA_LEVEL + 0.6 || y > 13) continue;
    const slope = Math.hypot(
      surface(x + 1, z) - surface(x - 1, z),
      surface(x, z + 1) - surface(x, z - 1),
    );
    if (slope > 1.7 || siteAt(x, z) || besideRoad(x, z) < 1.8) continue;
    if (toRectangle(x, z, [QUAY.from - 3, -52], [QUAY.to + 8, -26.5]) < 0) continue;
    if (toRectangle(x, z, QUARRY.min, QUARRY.max) < 13) continue;
    if (toRectangle(x, z, PIT.min, PIT.max) < 2 || toRectangle(x, z, [90, -4], [112, 20]) < 1) {
      continue;
    }
    const isInWay = obstacles.some(({ min, max }) => {
      return toRectangle(x, z, [min[0], min[2]], [max[0], max[2]]) < 1.6;
    });
    if (isInWay || Math.hypot(x - TRUCK_START[0], z - TRUCK_START[1]) < 8) continue;
    // Fewer of them in the town than on the hills.
    if (toRectangle(x, z, [-25, -18], [68, 50]) < 0 && random() < 0.72) continue;
    const mesh = y < SEA_LEVEL + 1 ? palm : y > 4.4 || random() < 0.35 ? pine : broadleaf;
    merger.add(mesh, [x, y - 0.1, z], random() * 360, 0.8 + random() * 0.6);
    planted++;
  }
}

/** Boulders along the mole and at the ends of the harbour. */
function addRocks(merger: Merger): void {
  const random = createRandom(11);
  const rocks = [0, 1, 2].map((kind) => {
    const mesh = new MeshBuilder();
    const [rows, sides] = [4, 6];
    const at = (row: number, side: number): Vec3 => {
      const [polar, angle] = [(row / rows) * Math.PI, ((side % sides) / sides) * 2 * Math.PI];
      const isPole = row === 0 || row === rows;
      const lump = 0.8 + 0.25 * Math.sin(3.1 * row + 1.9 * (isPole ? 0 : side % sides) + kind * 2);
      return [
        lump * Math.sin(polar) * Math.cos(angle),
        lump * 0.75 * Math.cos(polar),
        lump * Math.sin(polar) * Math.sin(angle),
      ];
    };
    const color: Finish = [['#77736b', '#6b6760', '#858076'][kind]!, 0.08];
    for (let row = 0; row < rows; row++) {
      for (let side = 0; side < sides; side++) {
        const [a, b] = [at(row, side), at(row, side + 1)];
        const [c, d] = [at(row + 1, side + 1), at(row + 1, side)];
        if (row > 0) mesh.face([a, b, c], color);
        if (row < rows - 1) mesh.face([a, c, d], color);
      }
    }
    return mesh.build();
  });
  for (let attempt = 0, laid = 0; attempt < 40_000 && laid < 520; attempt++) {
    const x = -52 + random() * 96;
    const z = -90 + random() * 56;
    const y = surface(x, z);
    if (y < 0.5 || y > 2.3 || besideRoad(x, z) < 0.6) continue;
    const slope = Math.hypot(
      surface(x + 0.5, z) - surface(x - 0.5, z),
      surface(x, z + 0.5) - surface(x, z - 0.5),
    );
    // Not in front of the wall.
    if (slope < 0.5 || slope > 1.4) continue;
    merger.add(rocks[laid % 3]!, [x, y, z], random() * 360, 0.6 + random() * 0.75);
    laid++;
  }
}

/** Up on the hills. */
const TURBINES: readonly Place[] = [
  [-58, 60],
  [-78, 58],
  [14, 74],
  [-96, 36],
];
const TOWER = 17;
const towerFoot = ([x, z]: Place): Vec3 => [x, surface(x, z) - 0.6, z];

function drawTower(): Mesh {
  const mesh = new MeshBuilder();
  const rows = 6;
  for (let i = 0; i < rows; i++) {
    const [from, to] = [(i / rows) * TOWER, ((i + 1) / rows) * TOWER];
    mesh.cylinder([0, from, 0], [0, to, 0], 0.6 - i * 0.055, WHITE, 18);
  }
  mesh.box([0, TOWER + 0.35, 0.3], [0.9, 0.9, 2.4], WHITE);
  return mesh.build();
}

/** Rotors that turn. Call `update` every frame. */
export class Turbines {
  readonly models: readonly Model[];
  #time = 0;

  constructor() {
    const mesh = new MeshBuilder();
    mesh.cylinder([0, 0, -0.5], [0, 0, 0.1], 0.42, WHITE, 16);
    for (let i = 0; i < 3; i++) {
      const angle = (i / 3) * 2 * Math.PI;
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      const at = (out: number, aside: number): [number, number] => [
        out * c - aside * s,
        out * s + aside * c,
      ];
      const outline = [at(0.3, -0.2), at(2.4, -0.42), at(8.6, -0.06), at(8.6, 0.06), at(0.3, 0.2)];
      mesh.slab(outline, -0.32, -0.2, WHITE);
    }
    const rotor = mesh.build();
    this.models = TURBINES.map((place) => {
      const [x, y, z] = towerFoot(place);
      return { mesh: rotor, position: [x, y + TOWER + 0.35, z - 1] };
    });
  }

  update(elapsed: number): void {
    this.#time += elapsed;
    this.models.forEach((model, i) => {
      model.rotation = rotationAround([0, 0, 1], this.#time * (52 + i * 5) + i * 40);
    });
  }
}
