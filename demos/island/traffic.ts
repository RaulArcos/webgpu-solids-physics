import {
  rotationAround,
  type Mesh,
  type Model,
  type Quaternion,
  type Vec3,
} from 'webgpu-solids-physics';
import type { Swell } from 'webgpu-water-physics';
import { drawBarge, type Barge } from '../coast/barge';
import { HULL } from '../coast/landscape';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import { exposure, RING, SEA_LEVEL, surface } from './island';
import { smoothstep, type Place } from './shapes';

const TYRE: Finish = ['#1b1c1e', 0.08];
const GLASS: Finish = ['#22323c', 1];
const LAMP: Finish = ['#fff3c8', 0.9];
const TAIL: Finish = ['#b3261e', 0.7];

const LANE = 1.7;
/** m/s */
const CRUISING = 7;
/** Metres that they keep from what is in front of them, from middle to middle. */
const GAP = 9;

interface Car {
  readonly model: Model;
  /** 1 with the points of the road, -1 against them. */
  readonly direction: 1 | -1;
  /** Metres along the road. */
  along: number;
  speed: number;
}

/** Cars that go around the island. They are only looked at, but wait for whatever is in their way. */
export class Traffic {
  readonly models: readonly Model[];
  readonly #cars: readonly Car[];

  constructor() {
    const paints = ['#c23b2b', '#e8e4da', '#3a6ea5', '#30343a', '#d9a02b', '#5d8a5a'];
    const cars = paints.map(drawCar);
    const bus = drawBus();
    const length = RING.points.length - 1;
    const count = 14;
    this.#cars = Array.from({ length: count }, (_, i) => ({
      model: { mesh: i % 7 === 3 ? bus : cars[i % cars.length]!, position: [0, 0, 0] as Vec3 },
      direction: i % 2 ? 1 : -1,
      along: ((i * 0.618) % 1) * length,
      speed: 0,
    }));
    this.models = this.#cars.map(({ model }) => model);
    this.update(0, []);
  }

  /** Places of the cars that go the way of the points of the road. */
  get sameWay(): readonly Vec3[] {
    return this.#cars.flatMap(({ model, direction }) => (direction === 1 ? [model.position!] : []));
  }

  /** `blockers` are the places of the machines. */
  update(elapsed: number, blockers: readonly Vec3[]): void {
    const step = Math.min(elapsed, 0.1);
    for (const car of this.#cars) {
      const free = this.#roomAhead(car, blockers);
      const wanted = CRUISING * Math.min(Math.max((free - GAP * 0.65) / GAP, 0), 1);
      const change = wanted < car.speed ? 7 : 2.5;
      car.speed += Math.min(Math.max(wanted - car.speed, -change * step), change * step);
      car.along += car.speed * car.direction * step;
      const { position, rotation } = placeOnRoad(car.along, car.direction);
      car.model.position = position;
      car.model.rotation = rotation;
    }
  }

  #roomAhead(car: Car, blockers: readonly Vec3[]): number {
    const length = RING.points.length - 1;
    let free = 1e3;
    for (const other of this.#cars) {
      if (other === car || other.direction !== car.direction) continue;
      const ahead = ((((other.along - car.along) * car.direction) % length) + length) % length;
      free = Math.min(free, ahead);
    }
    for (const [x, , z] of blockers) {
      for (const reach of [5, 8, 11, 14]) {
        const [px, , pz] = placeOnRoad(car.along + reach * car.direction, car.direction).position;
        if (Math.hypot(px - x, pz - z) < 2.5) free = Math.min(free, reach);
      }
    }
    return free;
  }
}

/** Place and direction on the right-hand lane. */
export function placeOnRoad(along: number, direction: 1 | -1, lane = LANE) {
  const { points } = RING;
  const last = points.length - 1;
  const at = (s: number): Vec3 => {
    const wrapped = ((s % last) + last) % last;
    const i = Math.floor(wrapped);
    const t = wrapped - i;
    const [ax, az] = points[i]!;
    const [bx, bz] = points[i + 1]!;
    const size = Math.hypot(bx - ax, bz - az) || 1;
    const aside = lane * direction;
    const x = ax + (bx - ax) * t - ((bz - az) / size) * aside;
    const z = az + (bz - az) * t + ((bx - ax) / size) * aside;
    return [x, surface(x, z) + 0.05, z];
  };
  const [position, ahead, behind] = [
    at(along),
    at(along + direction * 2),
    at(along - direction * 2),
  ];
  const heading = Math.atan2(-(ahead[2] - behind[2]), ahead[0] - behind[0]);
  return { position, heading, rotation: rotationAround([0, 1, 0], (heading * 180) / Math.PI) };
}

function addWheels(mesh: MeshBuilder, places: readonly number[], width: number): void {
  for (const x of places) {
    for (const side of [-1, 1]) {
      mesh.cylinder([x, 0.33, side * width - 0.1], [x, 0.33, side * width + 0.1], 0.33, TYRE, 14);
    }
  }
}

function drawCar(color: string): Mesh {
  const mesh = new MeshBuilder();
  const paint: Finish = [color, 0.6];
  addWheels(mesh, [-1.3, 1.3], 0.78);
  mesh.slab(
    [
      [-2.05, 0.35],
      [2.05, 0.35],
      [2.1, 0.75],
      [1.1, 0.95],
      [-1.95, 1],
      [-2.1, 0.8],
    ],
    -0.86,
    0.86,
    paint,
  );
  mesh.slab(
    [
      [-1.75, 0.98],
      [1, 0.94],
      [0.35, 1.45],
      [-1.35, 1.45],
    ],
    -0.76,
    0.76,
    GLASS,
  );
  mesh.box([-0.5, 1.47, 0], [1.6, 0.06, 1.46], paint);
  for (const side of [-1, 1]) {
    mesh.box([2.07, 0.66, side * 0.6], [0.06, 0.14, 0.34], LAMP);
    mesh.box([-2.07, 0.74, side * 0.6], [0.06, 0.14, 0.34], TAIL);
  }
  return mesh.build();
}

function drawBus(): Mesh {
  const mesh = new MeshBuilder();
  const paint: Finish = ['#2f8f83', 0.45];
  addWheels(mesh, [-2.6, 2.5], 1.02);
  mesh.box([0, 0.85, 0], [8, 1, 2.3], paint);
  mesh.box([0, 1.85, 0], [7.9, 1, 2.24], GLASS);
  mesh.box([0, 2.45, 0], [8, 0.24, 2.3], ['#ece8de', 0.3]);
  for (const x of [-3.9, -1.9, 0.1, 2.1]) mesh.box([x, 1.85, 0], [0.14, 1, 2.3], paint);
  for (const side of [-1, 1]) {
    mesh.box([4, 0.7, side * 0.8], [0.06, 0.18, 0.36], LAMP);
    mesh.box([-4, 0.7, side * 0.8], [0.06, 0.18, 0.36], TAIL);
  }
  return mesh.build();
}

/** The same waves as those of the sea, in metres. See swell.wgsl of the water engine. */
function swellHeight(swells: readonly Swell[], x: number, z: number, time: number): number {
  let sum = 0;
  for (const { height, length, direction } of swells) {
    const size = Math.hypot(...direction);
    const number = (2 * Math.PI) / length;
    const frequency = Math.sqrt(9.81 * number * Math.tanh(number * SEA_LEVEL));
    const phase = (number * (x * direction[0] + z * direction[1])) / size - frequency * time;
    sum += (height / 2) * Math.cos(phase);
  }
  return sum;
}

interface Floater {
  readonly model: Model;
  /** Middle and size of the round trip, in metres. */
  readonly center: readonly [x: number, z: number];
  readonly radius: number;
  /** m/s, or 0 for an anchor. */
  readonly speed: number;
}

/** Boats and buoys out at sea. Only looked at as well, but they go up and down with the waves. */
export class Regatta {
  readonly models: readonly Model[];
  readonly #floaters: readonly Floater[];

  constructor() {
    const sails = ['#f4f1e8', '#e8d3a0', '#d7e3ea', '#e9b9a4'].map(drawSailboat);
    const buoy = drawBuoy();
    const ship = drawBarge();
    const floater = (mesh: Mesh, x: number, z: number, radius: number, speed: number): Floater => ({
      model: { mesh, position: [x, SEA_LEVEL, z] },
      center: [x, z],
      radius,
      speed,
    });
    this.#floaters = [
      floater(sails[0]!, -78, -112, 30, 2.2),
      floater(sails[1]!, 70, -118, 24, 1.8),
      floater(sails[2]!, 150, -30, 20, 2),
      floater(sails[3]!, -150, -40, 26, 2.1),
      floater(sails[1]!, 158, 60, 22, 1.7),
      floater(sails[0]!, -60, 118, 24, 1.9),
      floater(ship, 20, -160, 60, 2.6),
      floater(buoy, -26, -92, 0, 0),
      floater(buoy, -6, -96, 0, 0),
      floater(buoy, -50, -104, 0, 0),
      floater(buoy, -20, -120, 0, 0),
      floater(buoy, 40, -104, 0, 0),
      floater(buoy, 122, -8, 0, 0),
    ];
    this.models = this.#floaters.map(({ model }) => model);
  }

  /** Everything makes way for the barge, since it would go right through. */
  update(time: number, swells: readonly Swell[], barge: Barge): void {
    this.#floaters.forEach(({ model, center, radius, speed }, i) => {
      const angle = radius > 0 ? (time * speed) / radius + i : 0;
      const [x, z] = makeWay(
        [center[0] + radius * Math.cos(angle), center[1] - radius * Math.sin(angle)],
        barge,
        radius > 0 ? 3 : 0.8,
      );
      const share = exposure(x, z);
      const at = (dx: number, dz: number) => share * swellHeight(swells, x + dx, z + dz, time);
      const reach = 1.2;
      const [tiltX, tiltZ] = [
        (at(reach, 0) - at(-reach, 0)) / (2 * reach),
        (at(0, reach) - at(0, -reach)) / (2 * reach),
      ];
      model.position = [x, SEA_LEVEL + at(0, 0), z];
      model.rotation = leaning(angle + Math.PI / 2, tiltX, tiltZ);
    });
  }
}

/** Moves something `size` metres wide to the side of the barge that it is on. */
function makeWay([x, z]: Place, { collider, heading }: Barge, size: number): Place {
  const [dx, dz] = [x - collider.position[0], z - collider.position[2]];
  const [c, s] = [Math.cos(heading), Math.sin(heading)];
  const ahead = dx * c - dz * s;
  const aside = dx * s + dz * c;
  const [length, width] = [HULL[0] / 2 + size, HULL[2] / 2 + size];
  if (Math.abs(ahead) >= length + 2 || Math.abs(aside) >= width) return [x, z];
  // Slowly while the bow comes closer.
  const share = smoothstep(length + 2, length - 1, Math.abs(ahead));
  const push = share * (aside < 0 ? -width - aside : width - aside);
  return [x + s * push, z + c * push];
}

/** Turned to a heading, and then leaning with the slope of the water. */
function leaning(heading: number, slopeX: number, slopeZ: number): Quaternion {
  const [s, c] = [Math.sin(heading / 2), Math.cos(heading / 2)];
  const [tx, tz] = [-slopeZ / 2, slopeX / 2];
  // The product of a small turn and one around y.
  const turned = [tx * c - tz * s, s, tz * c + tx * s, c] as const;
  const size = Math.hypot(...turned);
  return [turned[0] / size, turned[1] / size, turned[2] / size, turned[3] / size];
}

function drawSailboat(sail: string): Mesh {
  const mesh = new MeshBuilder();
  const hull: Finish = ['#f3efe6', 0.4];
  const rail = [
    [-2.6, 0.75],
    [-0.5, 0.95],
    [1.4, 0.7],
    [3, 0],
  ] as const;
  for (let i = 0; i + 1 < rail.length; i++) {
    const [[ax, aw], [bx, bw]] = [rail[i]!, rail[i + 1]!];
    for (const side of [1, -1]) {
      const top = (x: number, w: number): Vec3 => [x, 0.65, side * w];
      const low = (x: number, w: number): Vec3 => [x * 0.9, -0.35, side * w * 0.45];
      const quad = [low(ax, aw), low(bx, bw), top(bx, bw), top(ax, aw)];
      mesh.face(side > 0 ? quad : quad.reverse(), hull);
      const deck: Vec3[] = [[ax, 0.6, 0], top(ax, aw), top(bx, bw), [bx, 0.6, 0]];
      mesh.face(side > 0 ? deck : deck.reverse(), ['#b98c5c', 0.15]);
    }
  }
  mesh.box([-2.6, 0.2, 0], [0.08, 0.9, 1.4], hull);
  mesh.box([-0.4, 0.85, 0], [1.7, 0.45, 0.9], hull);
  mesh.cylinder([0.5, 0.5, 0], [0.5, 7, 0], 0.05, ['#c9ccd0', 0.7], 8);
  mesh.cylinder([0.5, 1.4, 0], [-2.3, 1.4, 0], 0.045, ['#c9ccd0', 0.7], 6);
  const cloth: Finish = [sail, 0.05];
  for (const corners of [
    [
      [0.42, 1.5, 0],
      [0.42, 6.8, 0],
      [-2.2, 1.5, 0.25],
    ],
    [
      [2.9, 0.75, 0],
      [0.55, 6, 0],
      [0.7, 1.1, 0.35],
    ],
  ] as Vec3[][]) {
    mesh.face(corners, cloth);
    mesh.face([...corners].reverse(), cloth);
  }
  return mesh.build();
}

function drawBuoy(): Mesh {
  const mesh = new MeshBuilder();
  const red: Finish = ['#c5362a', 0.4];
  mesh.cylinder([0, -0.4, 0], [0, 0.45, 0], 0.7, red, 18);
  mesh.cylinder([0, 0.45, 0], [0, 1.7, 0], 0.3, red, 14);
  mesh.cylinder([0, 1.1, 0], [0, 1.3, 0], 0.31, ['#f3efe6', 0.3], 14);
  mesh.cylinder([0, 1.7, 0], [0, 1.95, 0], 0.13, LAMP, 10);
  return mesh.build();
}
