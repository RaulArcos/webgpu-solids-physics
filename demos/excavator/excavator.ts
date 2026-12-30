import {
  combineRotations,
  rotateVector,
  rotationAround,
  type Body,
  type BoxCollider,
  type Collider,
  type Quaternion,
  type TrackCollider,
  type Vec3,
} from 'webgpu-solids-physics';
import {
  BOOM_BEND,
  BOOM_LENGTH,
  BUCKET_OUTLINE,
  BUCKET_SIZE,
  BUCKET_WIDTH,
  pointOn,
  solveArm,
  STICK_LENGTH,
  toBody,
  TRACK,
  type ArmPose,
  type JointName,
  type Joints,
  type Point,
} from './geometry';
import type { Obstacle } from './skip';

/** What the operator does with the levers, each from -1 to 1. */
export interface Levers extends Joints {
  /** Forwards. */
  drive: number;
  /** To the left. */
  steer: number;
  /** The handbrake, for those that have one. */
  brake: number;
}
export const LEVERS_AT_REST: Levers = {
  drive: 0,
  steer: 0,
  brake: 0,
  swing: 0,
  boom: 0,
  stick: 0,
  bucket: 0,
};

interface Hydraulics {
  readonly min: number;
  readonly max: number;
  /** Radians per second without a load. */
  readonly speed: number;
  /** Newton metres at which the relief valve opens and the joint stops. */
  readonly torque: number;
  /** The same when the angle gets smaller, if that is different. */
  readonly torqueBack?: number;
}

/** About what a machine of this size has. */
const HYDRAULICS: Readonly<Record<JointName, Hydraulics>> = {
  swing: { min: -Infinity, max: Infinity, speed: 0.75, torque: 60_000 },
  boom: { min: -0.75, max: 1.05, speed: 0.42, torque: 270_000, torqueBack: 160_000 },
  stick: { min: -2.65, max: -0.55, speed: 0.7, torque: 150_000 },
  bucket: { min: -2.75, max: 0.6, speed: 1.15, torque: 105_000 },
};
const JOINTS = ['swing', 'boom', 'stick', 'bucket'] as const;

/** Metres in one frame. More than that is another journey, not driving. */
const LONGEST_STEP = 1;

/** m/s of a belt or wheel that has run so many metres in all. */
export function beltSpeed(before: number, after: number, elapsed: number): number {
  const way = after - before;
  return Math.abs(way) > LONGEST_STEP ? 0 : way / elapsed;
}

export const PARKED: Joints = { swing: 0, boom: 0.62, stick: -1.75, bucket: -1.3 };

/** m/s of the tracks, driving straight and while turning on the spot. */
const DRIVE_SPEED = 1.3;
const TURN_SPEED = 0.95;
/** Seconds until the oil flows. */
const RESPONSE = 0.14;
/** The house is heavy, and a sudden start would throw out what is in the bucket. */
const SWING_RESPONSE = 0.4;
const DRIVE_RESPONSE = 0.3;

/** Rough thickness of the bucket, to keep it out of other steel. */
const SHELL = 0.19;
const STEEL_FRICTION = 0.4;
/** See `Collider.digs`. The teeth of a real bucket are much thinner than a grid cell. */
const BUCKET_DIGS = 0.4;
const TRACK_FRICTION = 0.95;

/** How hard obstacles push back when the tracks run into them, in N/m and N. */
const BUMPER_STIFFNESS = 500_000;
const BUMPER_LIMIT = 170_000;

/** A piece of the arm, and which part it moves with. */
interface ArmPart {
  readonly collider: Collider;
  readonly on: keyof ArmPose;
  readonly center: Point;
  readonly angle: number;
}

/** A crawler excavator: a body on two tracks, with an arm that is moved by hydraulics. */
export class Excavator {
  readonly body: Body;
  readonly colliders: readonly Collider[];
  readonly joints: Joints = { ...PARKED };
  /** Metres that the left and right track have run. */
  readonly travelled: [left: number, right: number] = [0, 0];
  /** How hard each joint has to work, where 1 is all it can do. */
  readonly strain: Joints = { swing: 0, boom: 0, stick: 0, bucket: 0 };

  readonly #start: Vec3;
  readonly #tracks: readonly [TrackCollider, TrackCollider];
  readonly #house: readonly { readonly collider: BoxCollider; readonly center: Vec3 }[];
  readonly #arm: readonly ArmPart[];
  readonly #obstacles: readonly Obstacle[];
  readonly #rates: Joints = { swing: 0, boom: 0, stick: 0, bucket: 0 };
  readonly #belts: [number, number] = [0, 0];

  /** `gear` multiplies the speed of the tracks, for long ways. */
  constructor(
    position: Vec3,
    obstacles: readonly Obstacle[] = [],
    readonly gear = 1,
  ) {
    this.#start = position;
    this.#obstacles = obstacles;
    this.body = { position };
    const { body } = this;
    const hidden = { body, visible: false } as const;

    const track = (z: number): TrackCollider => ({
      ...hidden,
      shape: 'track',
      position: [0, TRACK.height / 2, z],
      size: [TRACK.length, TRACK.height, TRACK.width],
      density: 850,
      friction: TRACK_FRICTION,
      belt: 0,
    });
    this.#tracks = [track(-TRACK.offset), track(TRACK.offset)];
    const belly: BoxCollider = {
      ...hidden,
      shape: 'box',
      position: [0, 0.68, 0],
      size: [2.2, 0.4, 1.5],
      density: 1200,
    };

    const housePart = (center: Vec3, size: Vec3, density: number) => ({
      center,
      collider: { ...hidden, shape: 'box', position: center, size, density } as BoxCollider,
    });
    this.#house = [
      housePart([-0.35, 0.62, 0], [2.3, 1.05, 2.3], 250),
      // The counterweight keeps it from tipping over.
      housePart([-1.75, 0.62, 0], [0.6, 1, 2.3], 2600),
    ];

    const beam = (
      on: keyof ArmPose,
      [a, b]: readonly [Point, Point],
      height: number,
      width: number,
      density: number,
    ): ArmPart => ({
      on,
      center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
      angle: Math.atan2(b[1] - a[1], b[0] - a[0]),
      collider: {
        ...hidden,
        shape: 'box',
        position: [0, 0, 0],
        size: [Math.hypot(b[0] - a[0], b[1] - a[1]), height, width],
        density,
        friction: STEEL_FRICTION,
      },
    });
    const bucket: ArmPart = {
      on: 'bucket',
      center: [BUCKET_SIZE[0] / 2, BUCKET_SIZE[1] / 2],
      angle: 0,
      collider: {
        ...hidden,
        shape: 'bucket',
        position: [0, 0, 0],
        size: BUCKET_SIZE,
        density: 480,
        friction: STEEL_FRICTION,
        digs: BUCKET_DIGS,
      },
    };
    this.#arm = [
      beam('boom', [[0, 0], BOOM_BEND], 0.5, 0.42, 900),
      beam('boom', [BOOM_BEND, [BOOM_LENGTH, 0]], 0.45, 0.42, 900),
      beam(
        'stick',
        [
          [-0.4, 0.08],
          [STICK_LENGTH, 0],
        ],
        0.38,
        0.36,
        900,
      ),
      bucket,
    ];

    this.colliders = [
      ...this.#tracks,
      belly,
      ...this.#house.map((part) => part.collider),
      ...this.#arm.map((part) => part.collider),
    ];
    this.#placeParts();
  }

  /** Weight in the bucket in kg. Only right while it hangs free. */
  get payload(): number {
    let force = 0;
    for (const { on, collider } of this.#arm) {
      if (on === 'bucket') force -= collider.load?.force[1] ?? 0;
    }
    return Math.max(force / 9.81, 0);
  }

  /** Radians that the machine is turned, seen from above. Growing turns left. */
  get heading(): number {
    const [x, , z] = rotateVector(this.body.rotation ?? [0, 0, 0, 1], [1, 0, 0]);
    return Math.atan2(-z, x);
  }

  /** Puts it back where it started. */
  reset(): void {
    Object.assign(this.joints, PARKED);
    for (const joint of JOINTS) this.#rates[joint] = this.strain[joint] = 0;
    this.#belts.fill(0);
    this.body.position = this.#start;
    this.body.rotation = [0, 0, 0, 1];
    this.#placeParts();
  }

  /** Puts it down somewhere else. */
  place(position: Vec3, heading: number): void {
    for (const joint of JOINTS) this.#rates[joint] = 0;
    this.#belts.fill(0);
    this.body.position = position;
    this.body.rotation = rotationAround([0, 1, 0], (heading * 180) / Math.PI);
  }

  /** Call every frame. */
  update(levers: Levers, elapsed: number): void {
    if (elapsed <= 0) return;
    const step = Math.min(elapsed, 1 / 20);
    this.#drive(levers, step);
    this.#measureStrain();
    for (const joint of JOINTS) {
      const { min, max, speed } = HYDRAULICS[joint];
      const flow = 1 - Math.exp(-step / (joint === 'swing' ? SWING_RESPONSE : RESPONSE));
      // The pump gives in as the pressure rises, until only the valves hold the load.
      const against = -this.strain[joint] * Math.sign(levers[joint]);
      const share = Math.min(Math.max(1 - against, 0), 1);
      this.#rates[joint] += (levers[joint] * speed * share - this.#rates[joint]) * flow;
      const before = this.joints[joint];
      const overlap = this.#overlap();
      this.joints[joint] = Math.min(Math.max(before + this.#rates[joint] * step, min), max);
      if (this.#overlap() > overlap + 1e-6) {
        this.joints[joint] = before;
        this.#rates[joint] = 0;
      }
    }
    this.#placeParts();
  }

  /** What someone else needs to know to show it the same way, besides where it is. */
  get motion(): readonly number[] {
    return [...JOINTS.map((joint) => this.joints[joint]), ...this.travelled];
  }

  /** Call every frame instead of `update` while someone else drives it, with their `motion`. */
  follow(motion: readonly number[], elapsed: number): void {
    if (elapsed <= 0) return;
    JOINTS.forEach((joint, i) => {
      const { min, max } = HYDRAULICS[joint];
      this.joints[joint] = Math.min(Math.max(motion[i]!, min), max);
      this.#rates[joint] = 0;
    });
    this.#tracks.forEach((track, i) => {
      const travelled = motion[JOINTS.length + i]!;
      track.belt = this.#belts[i] = beltSpeed(this.travelled[i]!, travelled, elapsed);
      this.travelled[i] = travelled;
    });
    this.#placeParts();
  }

  #drive({ drive, steer }: Levers, elapsed: number): void {
    const flow = 1 - Math.exp(-elapsed / DRIVE_RESPONSE);
    ([-1, 1] as const).forEach((side, i) => {
      const wanted = drive * DRIVE_SPEED + side * steer * TURN_SPEED;
      const speed = Math.min(Math.max(wanted, -DRIVE_SPEED), DRIVE_SPEED) * this.gear;
      this.#belts[i]! += (speed - this.#belts[i]!) * flow;
      if (Math.abs(this.#belts[i]!) < 1e-3) this.#belts[i] = 0;
      this.#tracks[i]!.belt = this.#belts[i];
      this.travelled[i]! += this.#belts[i]! * elapsed;
    });
    this.body.force = this.#bump();
  }

  /** Steel does not go through steel, but the grains know nothing of that. */
  #bump(): Vec3 {
    const force: [number, number, number] = [0, 0, 0];
    for (const x of [-1, -0.33, 0.33, 1]) {
      for (const z of [-1, 1]) {
        const [px, py, pz] = this.#toWorld([
          (x * TRACK.length) / 2,
          0.4,
          z * (TRACK.offset + TRACK.width / 2),
        ]);
        for (const obstacle of this.#obstacles) {
          // What moves is not on land.
          if (obstacle.toLocal) continue;
          const { min, max } = obstacle;
          if (py > max[1]) continue;
          const depths = [px - min[0], max[0] - px, pz - min[2], max[2] - pz] as const;
          const depth = Math.min(...depths);
          if (depth <= 0) continue;
          const push = Math.min(depth * BUMPER_STIFFNESS, BUMPER_LIMIT) / 2;
          const face = depths.indexOf(depth);
          force[face < 2 ? 0 : 2] += face % 2 === 0 ? -push : push;
        }
      }
    }
    return force;
  }

  /** How far the arm is inside of obstacles, in metres. */
  #overlap(): number {
    const pose = solveArm(this.joints);
    const { swing } = this.joints;
    let total = 0;
    const check = (point: Point, z: number) => {
      const place = this.#toWorld(toBody(point, z, swing));
      for (const obstacle of this.#obstacles) {
        const [x, y, w] = obstacle.toLocal?.(place) ?? place;
        for (const { min, max } of obstacle.walls) {
          const depth = Math.min(
            x - min[0],
            max[0] - x,
            y - min[1],
            max[1] - y,
            w - min[2],
            max[2] - w,
          );
          total += Math.max(depth, 0);
        }
      }
    };
    for (const point of BUCKET_OUTLINE) {
      for (const side of [-0.5, 0, 0.5]) {
        check(pointOn(pose.bucket, point), side * (BUCKET_WIDTH + SHELL));
      }
    }
    for (const x of [0.5, 1, 1.5]) check(pointOn(pose.stick, [x, -0.15]), 0);
    for (const x of [2.4, 3.2]) check(pointOn(pose.boom, [x, 0]), 0);
    return total;
  }

  #toWorld(point: Vec3): Vec3 {
    const { position, rotation = [0, 0, 0, 1] } = this.body;
    const [x, y, z] = rotateVector(rotation, point);
    return [x + position[0], y + position[1], z + position[2]];
  }

  /** Works out from the load on the arm how hard each cylinder is pushed back. */
  #measureStrain(): void {
    const pose = solveArm(this.joints);
    const { swing } = this.joints;
    const turn = this.body.rotation ?? ([0, 0, 0, 1] as const);
    const up = rotateVector(turn, [0, 1, 0]);
    const sideways = rotateVector(turn, [Math.sin(swing), 0, Math.cos(swing)]);
    const downstream = {
      swing: ['boom', 'stick', 'bucket'],
      boom: ['boom', 'stick', 'bucket'],
      stick: ['stick', 'bucket'],
      bucket: ['bucket'],
    } as const;
    for (const joint of JOINTS) {
      const pivot = joint === 'swing' ? ([0, 0] as const) : pose[joint].at;
      const hinge = this.#toWorld(toBody(pivot, 0, swing));
      const axis = joint === 'swing' ? up : sideways;
      let torque = 0;
      for (const { on, collider } of this.#arm) {
        const { load } = collider;
        if (!load || !(downstream[joint] as readonly string[]).includes(on)) continue;
        const [x, y, z] = this.#toWorld(collider.position);
        const arm = [x - hinge[0], y - hinge[1], z - hinge[2]] as const;
        const [fx, fy, fz] = load.force;
        torque += axis[0] * (arm[1] * fz - arm[2] * fy + load.torque[0]);
        torque += axis[1] * (arm[2] * fx - arm[0] * fz + load.torque[1]);
        torque += axis[2] * (arm[0] * fy - arm[1] * fx + load.torque[2]);
      }
      const { torque: limit, torqueBack = limit } = HYDRAULICS[joint];
      this.strain[joint] = torque / (torque > 0 ? torqueBack : limit);
    }
  }

  #placeParts(): void {
    const { swing } = this.joints;
    const pose = solveArm(this.joints);
    const turn = rotationAround([0, 1, 0], (swing * 180) / Math.PI);
    for (const { collider, center } of this.#house) {
      collider.position = toBody([center[0], center[1]], center[2], swing);
      collider.rotation = turn;
    }
    for (const { collider, on, center, angle } of this.#arm) {
      collider.position = toBody(pointOn(pose[on], center), 0, swing);
      collider.rotation = tilted(turn, pose[on].angle + angle);
    }
  }
}

/** Leans something in the plane of the arm. */
export const tilted = (turn: Quaternion, angle: number): Quaternion =>
  combineRotations(turn, rotationAround([0, 0, 1], (angle * 180) / Math.PI));
