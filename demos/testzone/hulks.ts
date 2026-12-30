import { combineRotations, rotateVector, type Body, type Vec3 } from 'webgpu-solids-physics';
import type { BoxCollider, BucketCollider } from 'webgpu-water-physics';
import type { Excavator } from '../excavator/excavator';
import { BUCKET_SIZE, TRACK } from '../excavator/geometry';
import type { LandFleet } from './fleet';

interface Hulk {
  readonly body: Body;
  readonly middle: Vec3;
  readonly collider: BoxCollider;
}

const UNSEEN = { visible: false, waterOnly: true, position: [0, -9, 0] as Vec3 } as const;

/** What the water feels of the machines on land: a box for each. The soil feels the real ones. */
export class Hulks {
  readonly colliders: readonly (BoxCollider | BucketCollider)[];
  readonly #boxes: readonly Hulk[];
  readonly #scoop: BucketCollider = { ...UNSEEN, shape: 'bucket', size: BUCKET_SIZE };
  readonly #excavator: Excavator;

  constructor({ excavator, truck, bulldozer, loader, roller, buggy }: LandFleet) {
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
      ...(buggy ? [hulk(buggy, 0.6, [3.2, 0.8, 1.8])] : []),
    ];
    this.colliders = [...this.#boxes.map(({ collider }) => collider), this.#scoop];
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

  /** Call every frame, after the machines have moved. */
  update(): void {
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
}

function placeOn({ position, rotation = [0, 0, 0, 1] }: Body, point: Vec3): Vec3 {
  const [x, y, z] = rotateVector(rotation, point);
  return [position[0] + x, position[1] + y, position[2] + z];
}
