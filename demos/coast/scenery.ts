import {
  rotationAround,
  type Collider as GrainCollider,
  type Mesh,
  type Model,
  type Vec3,
} from 'webgpu-solids-physics';
import type { BoxCollider } from 'webgpu-water-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import type { Obstacle } from '../excavator/skip';
import { groundLevel, LAND, LIGHTHOUSE, QUAY, SHED } from './landscape';

const CONCRETE: Finish = ['#a9a79f', 0.05];
const EDGE: Finish = ['#c9c5b8', 0.05];
const RUBBER: Finish = ['#232425', 0.1];
const WHITE: Finish = ['#f3efe6', 0.25];
const RED: Finish = ['#c23b2b', 0.25];
const IRON: Finish = ['#35393c', 0.3];
const LAMP: Finish = ['#ffe9a3', 1];
const WOOD: Finish = ['#9a744c', 0.05];
const PLANK: Finish = ['#7d5c3b', 0.05];
const BARK: Finish = ['#7a6248', 0.05];
const LEAF: Finish = ['#4f7f3a', 0.15];
const YOUNG_LEAF: Finish = ['#6b9c46', 0.15];

/** The wall along the harbour. Both the water and the soil push against it. */
export function createQuay(): { collider: BoxCollider; model: Model } {
  const length = QUAY.to - QUAY.from;
  const middle = (QUAY.from + QUAY.to) / 2;
  const mesh = new MeshBuilder();
  mesh.box([0, QUAY.top / 2, 0], [length, QUAY.top, QUAY.thickness], CONCRETE);
  mesh.box([0, QUAY.top, 0], [length + 0.1, 0.16, QUAY.thickness + 0.16], EDGE);
  for (let x = -length / 2 + 1.2; x < length / 2; x += 2.4) {
    const front = -QUAY.thickness / 2 - 0.1;
    mesh.cylinder(
      [x, QUAY.top - 0.75, front - 0.08],
      [x, QUAY.top - 0.75, front + 0.1],
      0.36,
      RUBBER,
    );
    mesh.cylinder([x + 1.2, QUAY.top, 0], [x + 1.2, QUAY.top + 0.4, 0], 0.12, IRON, 10);
    mesh.cylinder([x + 1.2, QUAY.top + 0.4, 0], [x + 1.2, QUAY.top + 0.5, 0], 0.19, IRON, 10);
  }
  return {
    collider: {
      shape: 'box',
      position: [middle, QUAY.top / 2, QUAY.z],
      size: [length, QUAY.top, QUAY.thickness],
      visible: false,
    },
    model: { mesh: mesh.build(), position: [middle, 0, QUAY.z] },
  };
}

export function drawLighthouse(): Mesh {
  const mesh = new MeshBuilder();
  mesh.cylinder([0, -1, 0], [0, 0.7, 0], 1, CONCRETE, 24);
  const [from, to, bands] = [0.7, 5.5, 5];
  for (let i = 0; i < bands; i++) {
    const at = (step: number) => from + ((to - from) * step) / bands;
    mesh.cylinder([0, at(i), 0], [0, at(i + 1), 0], 0.78 - i * 0.07, i % 2 ? RED : WHITE, 24);
  }
  mesh.cylinder([0, to, 0], [0, to + 0.12, 0], 0.8, IRON, 24);
  mesh.cylinder([0, to + 0.12, 0], [0, to + 0.8, 0], 0.36, LAMP, 16);
  mesh.cylinder([0, to + 0.8, 0], [0, to + 0.95, 0], 0.55, RED, 24);
  mesh.cylinder([0, to + 0.95, 0], [0, to + 1.2, 0], 0.3, RED, 16);
  for (let i = 0; i < 10; i++) {
    const angle = (i / 10) * 2 * Math.PI;
    const [px, pz] = [0.72 * Math.cos(angle), 0.72 * Math.sin(angle)];
    mesh.cylinder([px, to, pz], [px, to + 0.5, pz], 0.02, IRON, 5);
  }
  mesh.box([-0.77, 1.15, 0], [0.1, 0.9, 0.5], IRON);
  return mesh.build();
}

export function createLighthouse(): { collider: BoxCollider; model: Model } {
  const [x, z] = LIGHTHOUSE;
  return {
    collider: { shape: 'box', position: [x, 1.9, z], size: [1.4, 3.8, 1.4], visible: false },
    model: { mesh: drawLighthouse(), position: [x, 2.7, z] },
  };
}

export function createShed(): { collider: GrainCollider; model: Model; obstacle: Obstacle } {
  const [w, h, d] = [3, 2.1, 3.6];
  const mesh = new MeshBuilder();
  mesh.box([0, h / 2, 0], [w, h, d], WOOD);
  for (let z = -d / 2 + 0.2; z < d / 2; z += 0.4) {
    for (const side of [-1, 1]) mesh.box([(side * w) / 2, h / 2, z], [0.05, h, 0.06], PLANK);
  }
  // A roof with its ridge along z.
  mesh.slab(
    [
      [-w / 2 - 0.3, h - 0.1],
      [w / 2 + 0.3, h - 0.1],
      [0, h + 1.1],
    ],
    -d / 2 - 0.25,
    d / 2 + 0.25,
    RED,
  );
  mesh.box([w / 2, 0.85, 0.4], [0.08, 1.7, 0.95], WHITE);
  mesh.box([w / 2, 1.25, -1], [0.08, 0.6, 0.7], IRON);
  const [x, , z] = SHED;
  const y = groundLevel(x, z);
  const box = {
    min: [x - w / 2, y, z - d / 2] as Vec3,
    max: [x + w / 2, y + h, z + d / 2] as Vec3,
  };
  return {
    collider: {
      shape: 'box',
      position: [x, y + h / 2 - 0.4, z],
      size: [w, h + 0.8, d],
      visible: false,
    },
    model: { mesh: mesh.build(), position: [x, y, z] },
    obstacle: { ...box, walls: [box] },
  };
}

const PALMS: readonly (readonly [x: number, z: number, size: number, turn: number])[] = [
  [-16.2, 0.4, 1.1, 20],
  [-14.9, 9.4, 1, 200],
  [-3.4, 9.6, 1.15, 100],
  [3.6, 9.2, 0.95, 310],
  [-16.4, -3.9, 0.9, 260],
];

export function createPalms(): Model[] {
  const mesh = drawPalm();
  return PALMS.map(([x, z, , turn]) => ({
    mesh,
    position: [x, Math.min(groundLevel(x, z), LAND) - 0.1, z],
    rotation: rotationAround([0, 1, 0], turn),
  }));
}

export function drawPalm(): Mesh {
  const mesh = new MeshBuilder();
  const lean = (t: number): Vec3 => [0.9 * t * t, 3.6 * t, 0];
  const pieces = 7;
  for (let i = 0; i < pieces; i++) {
    mesh.cylinder(lean(i / pieces), lean((i + 1.08) / pieces), 0.16 - i * 0.011, BARK, 9);
  }
  const [cx, cy] = lean(1);
  const leaves = 11;
  for (let i = 0; i < leaves; i++) {
    const angle = (i / leaves) * 2 * Math.PI + (i % 2) * 0.2;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const lift = i % 2 ? 0.55 : 0.2;
    const at = (t: number, side: number): Vec3 => {
      const reach = 1.9 * t;
      const width = side * 0.26 * Math.sin(Math.PI * Math.min(t * 0.9 + 0.08, 1));
      const y = cy + lift * 1.8 * t - 1.75 * t * t - Math.abs(side) * 0.1;
      return [cx + cos * reach - sin * width, y, sin * reach + cos * width];
    };
    const finish = i % 2 ? YOUNG_LEAF : LEAF;
    const steps = 5;
    for (let j = 0; j < steps; j++) {
      const [a, b] = [j / steps, (j + 1) / steps];
      for (const side of [-1, 1]) {
        const corners = [at(a, 0), at(b, 0), at(b, side), at(a, side)];
        // Seen from above and from below.
        mesh.face(corners, finish);
        mesh.face([...corners].reverse(), finish);
      }
    }
  }
  mesh.cylinder([cx, cy - 0.15, 0.1], [cx, cy + 0.05, 0.1], 0.13, PLANK, 8);
  return mesh.build();
}

const CARGO: readonly (readonly [position: Vec3, turn: number, color: string])[] = [
  [[1.6, 2.1, 5], 12, '#2f6f9e'],
  [[-2.2, 2.1, 5], -20, '#d99a2b'],
  [[-10.6, 2.1, 1.2], 4, '#3c8a5d'],
  [[-14, 2.1, 5.2], 85, '#b4412c'],
];

/** Small shipping containers that lie on the floor of the ditch until water lifts them. */
export function createCargo(): { colliders: BoxCollider[]; models: Model[] } {
  const size: Vec3 = [1.7, 0.8, 0.85];
  const colliders = CARGO.map(([position, turn]): BoxCollider => ({
    shape: 'box',
    position,
    rotation: rotationAround([0, 1, 0], turn),
    size,
    density: 380,
    visible: false,
  }));
  const models = CARGO.map(([, , color], i) => ({
    mesh: drawContainer(size, color),
    body: colliders[i]!,
  }));
  return { colliders, models };
}

export function drawContainer([length, height, width]: Vec3, color: string): Mesh {
  const mesh = new MeshBuilder();
  const paint: Finish = [color, 0.25];
  mesh.box([0, 0, 0], [length - 0.05, height - 0.05, width - 0.05], paint);
  for (const side of [-1, 1]) {
    for (let x = -length / 2 + 0.14; x < length / 2 - 0.05; x += 0.142) {
      mesh.box([x, 0, (side * width) / 2 - side * 0.02], [0.07, height - 0.1, 0.04], paint);
    }
    for (const end of [-1, 1]) {
      const [y, z] = [(side * height) / 2 - side * 0.04, (end * width) / 2 - end * 0.04];
      mesh.box([0, y, z], [length, 0.08, 0.08], paint);
      mesh.box([(side * length) / 2 - side * 0.04, 0, z], [0.08, height, 0.08], paint);
    }
    mesh.box([length / 2, 0, side * 0.12], [0.03, height - 0.15, 0.03], EDGE);
  }
  return mesh.build();
}
