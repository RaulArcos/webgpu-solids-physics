import {
  combineRotations,
  rotateVector,
  rotationAround,
  type Body,
  type TrackCollider,
  type Vec3,
} from 'webgpu-solids-physics';
import type { BoxCollider, BucketCollider } from 'webgpu-water-physics';
import type { Excavator } from '../excavator/excavator';
import { BUCKET_SIZE, TRACK } from '../excavator/geometry';
import type { LandFleet, LandMachine } from './fleet';

interface Hulk {
  readonly body: Body;
  readonly middle: Vec3;
  readonly collider: BoxCollider;
}

/** One for each wheel of the machine in use, so its size changes with that. */
type WheelCollider = BoxCollider & { size: Vec3 };

const UNSEEN = { visible: false, waterOnly: true, position: [0, -9, 0] as Vec3 } as const;

/** Of the machine with the most of them. */
const MOST_WHEELS = 6;
/**
 * Side of the box that the water feels of a wheel, in radii. Its corners are where the tips of the lugs are,
 * so that it scoops water up as it turns.
 */
const PADDLE_SIZE = 1.5;

/**
 * What the water feels of the machines on land: a box for each, and the wheels of the one that somebody
 * drives. The soil feels the real ones.
 */
export class Hulks {
  readonly colliders: readonly (BoxCollider | BucketCollider)[];
  readonly #boxes: readonly Hulk[];
  readonly #scoop: BucketCollider = { ...UNSEEN, shape: 'bucket', size: BUCKET_SIZE };
  readonly #excavator: Excavator;
  readonly #fleet: LandFleet;
  readonly #wheels: readonly WheelCollider[] = Array.from({ length: MOST_WHEELS }, () => ({
    ...UNSEEN,
    shape: 'box' as const,
    size: [1, 1, 1] as Vec3,
  }));
  /** Radians that each of them has turned. */
  readonly #turned = new Array<number>(MOST_WHEELS).fill(0);

  constructor(fleet: LandFleet) {
    const { excavator, truck, bulldozer, loader, roller, buggy, racer } = fleet;
    this.#fleet = fleet;
    const hulk = ({ body }: { readonly body: Body }, height: number, size: Vec3): Hulk => ({
      body,
      middle: [0, height, 0],
      collider: { ...UNSEEN, shape: 'box', size },
    });
    this.#excavator = excavator;
    this.#boxes = [
      hulk(excavator, 0.45, [TRACK.length, 0.9, 3.2]),
      hulk(truck, 0.9, [6, 1.4, 2.5]),
      hulk(bulldozer, 0.6, [3.6, 1.2, 2.9]),
      hulk(loader, 0.8, [4.4, 1.3, 2.6]),
      hulk(roller, 0.8, [4.4, 1.4, 2.1]),
      hulk(buggy, 0.6, [3.2, 0.8, 1.8]),
      hulk(racer, 0.6, [3.8, 0.8, 2.1]),
    ];
    this.colliders = [...this.#boxes.map(({ collider }) => collider), this.#scoop, ...this.#wheels];
  }

  /** Whether a machine is there. */
  covers(point: Vec3): boolean {
    return this.#boxes.some(({ body, middle, collider: { size } }) => {
      const [x, y, z] = placeOn(body, middle);
      const [qx, qy, qz, qw] = body.rotation ?? [0, 0, 0, 1];
      const inside = rotateVector([-qx, -qy, -qz, qw], [point[0] - x, point[1] - y, point[2] - z]);
      return inside.every((value, axis) => Math.abs(value) < size[axis]! / 2);
    });
  }

  /** Call every frame, after the machines have moved, with the one that somebody drives. */
  update(driven: LandMachine | null, elapsed: number): void {
    this.#turnWheels(driven, elapsed);
    for (const { body, middle, collider } of this.#boxes) {
      collider.position = placeOn(body, middle);
      collider.rotation = body.rotation ?? [0, 0, 0, 1];
    }
    const { body, colliders } = this.#excavator;
    const bucket = colliders.find(({ shape }) => shape === 'bucket')!;
    this.#scoop.position = placeOn(body, bucket.position);
    this.#scoop.rotation = combineRotations(
      body.rotation ?? [0, 0, 0, 1],
      bucket.rotation ?? [0, 0, 0, 1],
    );
  }

  #turnWheels(driven: LandMachine | null, elapsed: number): void {
    const machine = driven && this.#fleet.at(driven);
    const wheels = machine ? wheelsOf(machine.colliders) : [];
    this.#wheels.forEach((collider, i) => {
      const wheel = wheels[i];
      if (!machine || !wheel) {
        collider.position = UNSEEN.position;
        return;
      }
      const { place, radius, width, steer, speed } = wheel;
      const side = PADDLE_SIZE * radius;
      this.#turned[i]! += (speed / radius) * elapsed;
      const { body } = machine;
      collider.size = [side, side, width];
      collider.position = placeOn(body, place);
      collider.rotation = combineRotations(
        body.rotation ?? [0, 0, 0, 1],
        combineRotations(
          rotationAround([0, 1, 0], steer * DEGREES),
          rotationAround([0, 0, 1], -this.#turned[i]! * DEGREES),
        ),
      );
    });
  }
}

const DEGREES = 180 / Math.PI;

interface Wheel {
  readonly place: Vec3;
  readonly radius: number;
  readonly width: number;
  /** Radians to the left. */
  readonly steer: number;
  /** m/s at the rim. */
  readonly speed: number;
}

/** None for a machine on tracks. */
function wheelsOf(parts: readonly { readonly shape: string }[]): readonly Wheel[] {
  const tracks = parts.filter((part): part is TrackCollider => part.shape === 'track');
  return tracks.flatMap(({ position: [x, y, z], size, axles = [], wheels, steering, belt = 0 }) =>
    axles.map((along, i) => ({
      place: [x + along, y + (wheels?.[i]?.rise ?? 0), z] as Vec3,
      radius: size[1] / 2,
      width: size[2],
      steer: steering?.[i] ?? 0,
      speed: wheels?.[i]?.speed ?? belt,
    })),
  );
}

function placeOn({ position, rotation = [0, 0, 0, 1] }: Body, point: Vec3): Vec3 {
  const [x, y, z] = rotateVector(rotation, point);
  return [position[0] + x, position[1] + y, position[2] + z];
}
