import {
  combineRotations,
  rotateVector,
  rotationAround,
  type Body,
  type BoxCollider,
  type Collider,
  type Mesh,
  type Model,
  type Quaternion,
  type TrackCollider,
  type Vec3,
} from 'webgpu-solids-physics';
import { Drivetrain, springsFor } from '../testzone/drivetrain';
import { Speedometer } from '../testzone/speedometer';
import { steeringAngles, tightestBend, type Axles } from '../testzone/steering';
import { beltSpeed } from '../excavator/excavator';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import type { Box, Obstacle } from '../excavator/skip';
import { clamp01, smoothstep } from './shapes';

/** What the driver does, each from -1 to 1. */
export interface Wheel {
  drive: number;
  /** To the left. */
  steer: number;
  /** Raises the bed. */
  tip: number;
}

/** m/s */
const TOP_SPEED = 12;
const REVERSE_SPEED = 3.5;
/** The first of the axles steers, the two at the back drive. */
const MOTOR = {
  drives: [0, 0.5, 0.5],
  force: 42_000,
  brakes: 75_000,
  power: 210_000,
  topSpeed: TOP_SPEED,
  reverseSpeed: REVERSE_SPEED,
} as const;
/** Stiff, for all that it carries. */
const SPRINGS = { sag: 0.05, droop: 0.05, bump: 0.16, damping: 0.4, wheelMass: 260 } as const;
/** Tightest turn in radians per metre, and the most it turns in a second. */
const CURVATURE = 0.17;
const TURN_RATE = 0.75;
/** m/s² sideways that it takes without sliding. */
const GRIP = 4.2;
const STEERING_SECONDS = 0.25;
/** Radians, and radians per second. */
const STEEPEST = 0.95;
const TIP_SPEED = 0.28;

const WHEELS = { length: 4.4, height: 1, width: 0.55, offset: 1 } as const;
/**
 * The mass of the whole truck but its bed. The soil has no need to feel the rest, and the layer has room
 * for no more than 40 colliders, of which the excavator takes 9.
 */
const WHEEL_DENSITY = 1270;
const AXLES = [1.72, -0.95, -1.95] as const;
const STEERING: Axles = { at: AXLES, steers: [true, false, false], pivot: -1.45 };
/** Outside of the bed, and where it is when it lies flat. */
const BED: Vec3 = [4.1, 1.45, 2.6];
const BED_AT: Vec3 = [-0.95, 1.95, 0];
const HINGE = { x: -2.75, y: 1.3 } as const;
const WALL = 0.3;
const FLOOR = 0.4;
/** What the grains feel of the walls, which goes on outside of what is drawn: at least two cells. */
const FELT_WALL = 0.55;
/** Radians from which the tailgate opens. */
const UNLOCKED = 0.1;
const BUMPER_STIFFNESS = 300_000;
const BUMPER_LIMIT = 140_000;
const HALF = { length: 3.1, width: 1.3 } as const;

interface BedPart {
  readonly collider: BoxCollider;
  /** Relative to the middle of the bed. */
  readonly center: Vec3;
  readonly isGate: boolean;
}

/** A dump truck. Its wheels are belts, like those of the excavator, with a bed that grains lie in. */
export class Truck implements Obstacle {
  readonly body: Body;
  readonly colliders: readonly Collider[];
  readonly models: readonly Model[];
  readonly min: Vec3 = [-HALF.length, 0, -HALF.width];
  readonly max: Vec3 = [HALF.length, 2.7, HALF.width];
  readonly walls: readonly Box[];
  /** m/s */
  speed = 0;
  /** Radians that the bed is raised. */
  tilt = 0;
  readonly #start: Vec3;
  readonly #belts: readonly [TrackCollider, TrackCollider];
  readonly #bed: readonly BedPart[];
  readonly #obstacles: readonly Obstacle[];
  readonly #bedModel: Model;
  readonly #gate: Model;
  readonly #ram: Model;
  readonly #drivetrain: Drivetrain;
  /** Radians to the left, of the wheels on the left and right. */
  #angles: readonly [readonly number[], readonly number[]] = [[], []];
  readonly #speedometer: Speedometer;
  readonly #wheels: readonly {
    readonly model: Model;
    readonly side: 0 | 1;
    readonly axle: number;
  }[];
  /** 1/m of the bend that the front wheels are set to. */
  #bend = 0;
  #rolled = 0;
  #load = 0;

  constructor(position: Vec3, obstacles: readonly Obstacle[] = []) {
    this.#start = position;
    this.#obstacles = obstacles;
    this.body = { position };
    const { body } = this;
    const hidden = { body, visible: false } as const;
    const belt = (z: number): TrackCollider => ({
      ...hidden,
      shape: 'track',
      position: [-0.15, WHEELS.height / 2, z],
      size: [WHEELS.length, WHEELS.height, WHEELS.width],
      density: WHEEL_DENSITY,
      axles: AXLES.map((x) => x + 0.15),
      friction: 0.95,
      belt: 0,
    });
    const box = (at: Vec3, size: Vec3, density: number): BoxCollider => ({
      ...hidden,
      shape: 'box',
      position: at,
      size,
      density,
    });
    const [w, h, d] = [BED[0] / 2, BED[1] / 2, BED[2] / 2];
    const plate = (center: Vec3, size: Vec3, isGate = false): BedPart => ({
      center,
      isGate,
      collider: { ...box(center, size, 110), friction: 0.25 },
    });
    const outside = FELT_WALL / 2 - WALL;
    this.#bed = [
      plate([0, FLOOR - h - FELT_WALL / 2, 0], [2 * w + 0.2, FELT_WALL, 2 * d + 0.4]),
      plate([0, 0.05, -d - outside], [2 * w + 0.2, 2 * h + 0.1, FELT_WALL]),
      plate([0, 0.05, d + outside], [2 * w + 0.2, 2 * h + 0.1, FELT_WALL]),
      plate([w + outside, 0.05, 0], [FELT_WALL, 2 * h + 0.1, 2 * d]),
      plate([-w - outside, 0.05, 0], [FELT_WALL, 2 * h + 0.1, 2 * d - 0.7], true),
    ];
    const bed = this.#bed.map(({ collider }) => collider);
    const sides = [belt(-WHEELS.offset), belt(WHEELS.offset)] as const;
    const resting = bed.map((part) => ({
      ...part,
      position: part.position.map((value, axis) => value + BED_AT[axis]!) as unknown as Vec3,
    }));
    const suspension = springsFor([...sides, ...resting], AXLES, SPRINGS);
    this.#belts = [
      { ...sides[0], suspension },
      { ...sides[1], suspension },
    ];
    this.#drivetrain = new Drivetrain(MOTOR, this.#belts);
    this.colliders = [...this.#belts, ...bed];
    const at = ([x, y, z]: Vec3, [sx, sy, sz]: Vec3): Box => ({
      min: [BED_AT[0] + x - sx, BED_AT[1] + y - sy, z - sz],
      max: [BED_AT[0] + x + sx, BED_AT[1] + y + sy, z + sz],
    });
    this.walls = [
      at([0, -h, 0], [w, 0.4, d]),
      at([-w, 0, 0], [0.15, h, d]),
      at([w, 0, 0], [0.15, h, d]),
      at([0, 0, -d], [w, h, 0.15]),
      at([0, 0, d], [w, h, 0.15]),
      { min: [1.5, 0, -1.2], max: [3, 2.7, 1.2] },
    ];

    this.#bedModel = { mesh: drawBed(), body };
    this.#gate = { mesh: drawGate(), body };
    this.#ram = { mesh: drawRam(), body };
    this.#speedometer = new Speedometer(body);
    const wheel = drawWheel();
    this.#wheels = AXLES.flatMap((x, axle) =>
      ([0, 1] as const).map((side) => ({
        side,
        axle,
        model: { mesh: wheel, body, position: [x, 0.5, side === 0 ? -1.02 : 1.02] as Vec3 },
      })),
    );
    this.models = [
      { mesh: drawFrame(), body },
      { mesh: drawCab(), body },
      this.#bedModel,
      this.#gate,
      this.#ram,
      ...this.#wheels.map(({ model }) => model),
    ];
    this.#placeBed();
  }

  /** The floor of the bed. */
  get floor(): BoxCollider {
    return this.#bed[0]!.collider;
  }

  get #rotation(): Quaternion {
    return this.body.rotation ?? [0, 0, 0, 1];
  }

  get heading(): number {
    const [x, , z] = rotateVector(this.#rotation, [1, 0, 0]);
    return Math.atan2(-z, x);
  }

  /** What is in the bed, in kg. */
  get cargo(): number {
    return this.#load;
  }

  toLocal(point: Vec3): Vec3 {
    const [x, y, z] = this.body.position;
    const [qx, qy, qz, qw] = this.#rotation;
    return rotateVector([-qx, -qy, -qz, qw], [point[0] - x, point[1] - y, point[2] - z]);
  }

  reset(): void {
    this.speed = this.tilt = this.#bend = this.#load = 0;
    this.#drivetrain.reset();
    this.body.position = this.#start;
    this.body.rotation = [0, 0, 0, 1];
    this.#placeBed();
  }

  /** Puts it down somewhere else. */
  place(position: Vec3, heading: number): void {
    this.speed = this.#bend = 0;
    this.#drivetrain.reset();
    this.body.position = position;
    this.body.rotation = rotationAround([0, 1, 0], (heading * 180) / Math.PI);
  }

  /** Call every frame. */
  update({ drive, steer, tip }: Wheel, elapsed: number): void {
    if (elapsed <= 0) return;
    const step = Math.min(elapsed, 1 / 20);
    // Slowly with the bed up, or it falls over.
    const isTooFast = this.tilt > 0.1 && Math.abs(this.speed) > TOP_SPEED / 4;
    this.#speedometer.update(step);
    this.#drivetrain.update(isTooFast ? 0 : drive, step);
    this.speed = this.#drivetrain.speed;
    const pace = Math.max(this.#speedometer.speed, 0.1);
    const limits = { curvature: CURVATURE, turnRate: TURN_RATE, grip: GRIP };
    const tightest = tightestBend(STEERING, limits, pace);
    this.#bend += (steer * tightest - this.#bend) * (1 - Math.exp(-step / STEERING_SECONDS));
    this.#steer();

    this.tilt = Math.min(Math.max(this.tilt + tip * TIP_SPEED * step, 0), STEEPEST);
    this.#placeBed();
    this.body.force = this.#bump();
    this.#rolled += this.speed * step;
    this.#turnWheels();
    this.#weigh(step);
  }

  /** What someone else needs to know to show it the same way, besides where it is. */
  get motion(): readonly number[] {
    return [this.tilt, this.#bend, this.#rolled];
  }

  /** Call every frame instead of `update` while someone else drives it, with their `motion`. */
  follow([tilt = 0, bend = 0, rolled = 0]: readonly number[], elapsed: number): void {
    if (elapsed <= 0) return;
    this.speed = beltSpeed(this.#rolled, rolled, elapsed);
    for (const belt of this.#belts) belt.belt = this.speed;
    this.tilt = Math.min(Math.max(tilt, 0), STEEPEST);
    this.#bend = bend;
    this.#steer();
    this.#rolled = rolled;
    this.#placeBed();
    this.#turnWheels();
    this.#weigh(elapsed);
  }

  #steer(): void {
    this.#angles = [
      steeringAngles(STEERING, this.#bend, -WHEELS.offset),
      steeringAngles(STEERING, this.#bend, WHEELS.offset),
    ];
    this.#belts.forEach((belt, side) => (belt.steering = this.#angles[side as 0 | 1]));
  }

  #turnWheels(): void {
    const spin = rotationAround([0, 0, 1], (-this.#rolled / 0.5) * (180 / Math.PI));
    for (const { model, side, axle } of this.#wheels) {
      const [x, , z] = model.position!;
      model.position = [x, 0.5 + this.#drivetrain.riseOf(side, axle), z];
      const angle = this.#angles[side][axle] ?? 0;
      model.rotation = combineRotations(rotationAround([0, 1, 0], (angle * 180) / Math.PI), spin);
    }
  }

  #weigh(elapsed: number): void {
    const pressing = this.#bed.reduce(
      (sum, { collider }) => sum - (collider.load?.force[1] ?? 0),
      0,
    );
    const weight = pressing / 9.81;
    this.#load += (Math.max(weight, 0) - this.#load) * (1 - Math.exp(-elapsed / 0.6));
  }

  #placeBed(): void {
    const { tilt } = this;
    const [c, s] = [Math.cos(tilt), Math.sin(tilt)];
    const onBed = ([x, y, z]: Vec3): Vec3 => {
      const [ox, oy] = [BED_AT[0] + x - HINGE.x, BED_AT[1] + y - HINGE.y];
      return [HINGE.x + ox * c - oy * s, HINGE.y + ox * s + oy * c, z];
    };
    const turned = (angle: number) => rotationAround([0, 0, 1], (angle * 180) / Math.PI);
    // The gate hangs from its upper edge, so it opens by itself.
    const open = tilt * 1.15 * smoothstep(UNLOCKED, 0.45, tilt);
    const [top, rear] = [BED[1] / 2, -BED[0] / 2 + WALL / 2];
    for (const { collider, center, isGate } of this.#bed) {
      let at = center;
      if (isGate) {
        const [dx, dy] = [center[0] - rear, center[1] - top];
        const [gc, gs] = [Math.cos(open), Math.sin(open)];
        at = [rear + dx * gc + dy * gs, top - dx * gs + dy * gc, 0];
      }
      collider.position = onBed(at);
      collider.rotation = turned(isGate ? tilt - open : tilt);
    }
    this.#bedModel.position = onBed([0, 0, 0]);
    this.#bedModel.rotation = turned(tilt);
    this.#gate.position = onBed([rear, top, 0]);
    this.#gate.rotation = turned(tilt - open);
    // Reaches from the frame to the front of the bed.
    const end: Vec3 = [HINGE.x + 3.4 * c, HINGE.y + 3.4 * s, 0];
    this.#ram.position = end;
    this.#ram.rotation = rotationAround([0, 0, 1], -clamp01(this.tilt) * 14);
    this.#ram.visible = this.tilt > 0.03;
  }

  /** Pushes it out of buildings. */
  #bump(): Vec3 {
    const force: [number, number, number] = [0, 0, 0];
    const [bx, , bz] = this.body.position;
    for (const obstacle of this.#obstacles) {
      const { min, max } = obstacle;
      if (obstacle.toLocal || bx < min[0] - 5 || bx > max[0] + 5) continue;
      if (bz < min[2] - 5 || bz > max[2] + 5) continue;
      for (const along of [-1, -0.35, 0.35, 1]) {
        for (const side of [-1, 1]) {
          const arm = rotateVector(this.#rotation, [along * HALF.length, 0.6, side * HALF.width]);
          const [px, pz] = [bx + arm[0], bz + arm[2]];
          const depths = [px - min[0], max[0] - px, pz - min[2], max[2] - pz] as const;
          const depth = Math.min(...depths);
          if (depth <= 0) continue;
          const face = depths.indexOf(depth);
          const push = Math.min(depth * BUMPER_STIFFNESS, BUMPER_LIMIT) / 2;
          force[face < 2 ? 0 : 2] += face % 2 === 0 ? -push : push;
          this.speed *= 0.9;
        }
      }
    }
    return force;
  }
}

const RED: Finish = ['#c8452c', 0.4];
const BED_PAINT: Finish = ['#d9a02b', 0.3];
const RIB: Finish = ['#b98622', 0.3];
const DARK: Finish = ['#2c2f33', 0.2];
const TYRE: Finish = ['#1b1c1e', 0.08];
const STEEL: Finish = ['#9a9ea2', 0.6];
const GLASS: Finish = ['#22323c', 1];
const LAMP: Finish = ['#fff3c8', 0.9];
const WHITE: Finish = ['#ece8de', 0.3];

function drawFrame(): Mesh {
  const mesh = new MeshBuilder();
  for (const side of [-1, 1]) {
    mesh.box([-0.1, 0.98, side * 0.42], [5.9, 0.24, 0.14], DARK);
    mesh.box([0.55, 0.72, side * 1.02], [0.9, 0.5, 0.42], STEEL);
    mesh.box([3.13, 0.95, side * 0.85], [0.08, 0.2, 0.36], LAMP);
  }
  mesh.cylinder([0.95, 1.1, 0.95], [0.95, 2.85, 0.95], 0.08, STEEL, 12);
  mesh.box([3.12, 0.72, 0], [0.18, 0.34, 2.4], DARK);
  return mesh.build();
}

function drawCab(): Mesh {
  const mesh = new MeshBuilder();
  for (const side of [-1, 1]) {
    mesh.box([1.72, 1.12, side * 1.05], [1.35, 0.1, 0.5], RED);
    mesh.box([2.7, 2.1, side * 1.38], [0.08, 0.42, 0.18], DARK);
  }
  const outline = [
    [1.42, 0.98],
    [3.1, 0.98],
    [3.12, 1.62],
    [2.88, 2.62],
    [1.42, 2.62],
  ] as const;
  mesh.slab(outline, -1.18, 1.18, RED);
  mesh.slab(
    [
      [1.75, 1.68],
      [2.95, 1.68],
      [2.77, 2.45],
      [1.75, 2.45],
    ],
    -1.2,
    1.2,
    GLASS,
  );
  mesh.slab(
    [
      [3.11, 1.72],
      [3.15, 1.72],
      [2.96, 2.46],
      [2.92, 2.46],
    ],
    -1.02,
    1.02,
    GLASS,
  );
  mesh.box([3.13, 1.3, 0], [0.06, 0.36, 1.3], DARK);
  mesh.box([2.15, 2.68, 0], [1.3, 0.1, 2.2], WHITE);
  return mesh.build();
}

/** Around the middle of the collider. */
function drawBed(): Mesh {
  const mesh = new MeshBuilder();
  const [w, h, d] = [BED[0] / 2, BED[1] / 2, BED[2] / 2];
  mesh.box([0, -h + FLOOR / 2, 0], [2 * w, FLOOR, 2 * d], BED_PAINT);
  for (const side of [-1, 1]) {
    mesh.box([0, 0, side * (d - WALL / 2)], [2 * w, 2 * h, WALL], BED_PAINT);
    mesh.box([0, h, side * (d - WALL / 2)], [2 * w + 0.06, 0.12, WALL + 0.08], RIB);
    for (let x = -w + 0.3; x < w; x += 0.7) {
      mesh.box([x, 0, side * (d + 0.03)], [0.14, 2 * h, 0.1], RIB);
    }
  }
  mesh.box([w - WALL / 2, 0, 0], [WALL, 2 * h, 2 * d - 0.02], BED_PAINT);
  // The shield over the cab.
  mesh.box([w + 0.35, h + 0.02, 0], [1, 0.08, 2 * d], RIB);
  return mesh.build();
}

/** Hangs down from its hinge. */
function drawGate(): Mesh {
  const mesh = new MeshBuilder();
  const [height, width] = [BED[1] - FLOOR + 0.02, BED[2] - 2 * WALL - 0.02];
  mesh.box([0, -height / 2, 0], [WALL * 0.6, height, width], BED_PAINT);
  for (const z of [-0.6, 0, 0.6]) {
    mesh.box([-WALL * 0.35, -height / 2, z], [0.08, height, 0.14], RIB);
  }
  mesh.cylinder([0, 0, -width / 2 - 0.2], [0, 0, width / 2 + 0.2], 0.07, DARK, 10);
  return mesh.build();
}

function drawRam(): Mesh {
  return new MeshBuilder()
    .cylinder([0, -1.5, 0], [0, 0, 0], 0.11, STEEL, 14)
    .cylinder([0, -3, 0], [0, -1.4, 0], 0.16, DARK, 14)
    .build();
}

function drawWheel(): Mesh {
  const mesh = new MeshBuilder();
  mesh.cylinder([0, 0, -0.24], [0, 0, 0.24], 0.5, TYRE, 22);
  for (const side of [-1, 1]) {
    mesh.cylinder([0, 0, side * 0.2], [0, 0, side * 0.26], 0.29, STEEL, 16);
    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * 2 * Math.PI;
      const [x, y] = [0.18 * Math.cos(angle), 0.18 * Math.sin(angle)];
      mesh.cylinder([x, y, side * 0.25], [x, y, side * 0.285], 0.035, DARK, 6);
    }
  }
  return mesh.build();
}
