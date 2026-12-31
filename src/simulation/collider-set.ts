import { Readback } from '../gpu/readback';
import { StructArray } from '../gpu/struct';
import {
  angularVelocity,
  multiply,
  NO_ROTATION,
  rotateVector,
  type Quaternion,
} from '../math/quaternion';
import { add, scale, subtract, type Vec3 } from '../math/vec3';
import type { Body } from './body';
import { BodySet } from './body-set';
import {
  boundingRadius,
  colliderExtent,
  isLoose,
  massProperties,
  shapeId,
  type Collider,
} from './collider';
import { PARTICLES_PER_CELL, type SimulationConfig } from './config';
import { ColliderLayout, MAX_COLLIDERS } from './layouts';
import { poseAt, type Pose, type Sighting } from './pose';

const WATER_DENSITY = 1000;
const NONE: Vec3 = [0, 0, 0];

interface Slot {
  readonly collider: Collider;
  /** Pose the GPU has. A different one on the collider means the user moved it. */
  position: Vec3;
  rotation: Quaternion;
  readonly startPosition: Vec3;
  readonly startRotation: Quaternion;
  force: Vec3;
  torque: Vec3;
  /** Whether the GPU still needs a zero velocity for a solid that stopped moving. */
  moving: boolean;
  /** Number of the last read that began before a pose was set from here, and so has the old one. */
  changedAt: number;
  /** Null until its pose has come back from the GPU. */
  seen: Sighting | null;
}

/**
 * Keeps the GPU's copy of the colliders in step with the user's objects.
 *
 * Each collider gets a slot for as long as it is in the list. Fixed colliders are uploaded when
 * they move. Loose ones are moved by the GPU, and their pose is read back into the object.
 */
export class ColliderSet {
  readonly buffer: GPUBuffer;
  readonly bodies: BodySet;
  readonly #device: GPUDevice;
  readonly #config: SimulationConfig;
  readonly #readback: Readback;
  readonly #slots: (Slot | null)[];
  #reads = 0;

  /** `capacity` is how many slots to use. The rest is left for others to fill in. */
  constructor(
    device: GPUDevice,
    config: SimulationConfig,
    readonly capacity = MAX_COLLIDERS,
  ) {
    this.#device = device;
    this.#slots = Array.from({ length: capacity }, () => null);
    this.#config = config;
    this.bodies = new BodySet(device, config);
    const size = ColliderLayout.size * MAX_COLLIDERS;
    const { STORAGE, COPY_DST, COPY_SRC } = GPUBufferUsage;
    this.buffer = device.createBuffer({
      label: 'colliders',
      size,
      usage: STORAGE | COPY_DST | COPY_SRC,
    });
    this.#readback = new Readback(device, 'colliders', [{ buffer: this.buffer, size }]);
  }

  /** The collider in each slot, in the order the shaders see them. */
  get slots(): readonly (Collider | null)[] {
    return this.#slots.map((slot) => slot?.collider ?? null);
  }

  /** Call once per frame. `elapsed` is used to work out how fast each fixed collider moves. */
  update(colliders: readonly Collider[], elapsed: number): void {
    const wanted = new Set(colliders);
    this.#slots.forEach((slot, index) => {
      if (slot && !wanted.has(slot.collider)) {
        this.#slots[index] = null;
        this.#device.queue.writeBuffer(this.buffer, index * ColliderLayout.size, EMPTY_SLOT);
      }
    });

    const present = new Set(this.#slots.map((slot) => slot?.collider));
    for (const collider of wanted) {
      if (present.has(collider)) continue;
      const index = this.#slots.indexOf(null);
      if (index === -1) break;
      const { position, rotation = NO_ROTATION } = collider;
      this.#slots[index] = {
        collider,
        position,
        rotation,
        startPosition: position,
        startRotation: rotation,
        force: collider.force ?? NONE,
        torque: collider.torque ?? NONE,
        moving: false,
        changedAt: 0,
        seen: null,
      };
      this.#upload(index, [0, 0, 0], [0, 0, 0]);
    }

    this.#slots.forEach((slot, index) => {
      if (!slot) return;
      this.#follow(slot, index, elapsed);
      this.#updateForces(slot, index);
    });
    this.bodies.update(this.slots, elapsed);
  }

  /** Puts loose colliders back where they started. */
  reset(): void {
    this.bodies.reset();
    this.#slots.forEach((slot, index) => {
      if (!slot || !isLoose(slot.collider)) return;
      slot.collider.position = slot.position = slot.startPosition;
      slot.collider.rotation = slot.rotation = slot.startRotation;
      this.#upload(index, [0, 0, 0], [0, 0, 0]);
    });
  }

  /** Records a copy of the colliders. Call `finishRead` after submitting. */
  recordRead(encoder: GPUCommandEncoder): void {
    this.bodies.recordRead(encoder);
    if (this.#slots.some((slot) => slot && isLoose(slot.collider))) this.#readback.record(encoder);
  }

  /** `time` is the simulated second that the copy is from. */
  finishRead(time: number): void {
    this.bodies.finishRead(time);
    const read = ++this.#reads;
    this.#readback.finish((data) => this.#applyPoses(data, read, time));
  }

  /** Where a body or a loose collider is at a simulated second, or null if only you move it. */
  poseAt(solid: Body | Collider, time: number): Pose | null {
    const slot = this.#slots.find((slot) => slot?.collider === solid);
    if (!slot) return this.bodies.poseAt(solid, time);
    // Moved from outside, it is where it was put.
    if (!slot.seen || solid.position !== slot.position) return null;
    return poseAt(solid, slot.seen, time);
  }

  destroy(): void {
    this.bodies.destroy();
    this.buffer.destroy();
    this.#readback.destroy();
  }

  #follow(slot: Slot, index: number, elapsed: number): void {
    // The GPU moves the parts of a body.
    if (slot.collider.body) return;
    const { position, rotation = NO_ROTATION, density } = slot.collider;
    const moved = position !== slot.position || rotation !== slot.rotation;
    if (!moved && !slot.moving) return;

    const isFixed = density === undefined && moved && elapsed > 0;
    const velocity = isFixed
      ? scale(subtract(position, slot.position), 1 / elapsed)
      : ([0, 0, 0] as const);
    const spin = isFixed ? angularVelocity(slot.rotation, rotation, elapsed) : ([0, 0, 0] as const);
    slot.position = position;
    slot.rotation = rotation;
    slot.moving = isFixed;
    this.#upload(index, velocity, spin);
  }

  /** Written on its own, so the pose that the GPU worked out is left alone. */
  #updateForces(slot: Slot, index: number): void {
    const { force = NONE, torque = NONE } = slot.collider;
    if (force === slot.force && torque === slot.torque) return;
    slot.force = force;
    slot.torque = torque;

    const { offsets, size } = ColliderLayout;
    const data = new StructArray(ColliderLayout);
    data.set(0, this.#solverForces(slot));
    this.#device.queue.writeBuffer(
      this.buffer,
      index * size + offsets.push,
      data.data,
      offsets.push,
      size - offsets.push,
    );
  }

  #solverForces({ force, torque }: Slot): { push: Vec3; twist: Vec3 } {
    const { cellSize, timeStep } = this.#config;
    const toPush = timeStep ** 2 / (this.#particleMass() * cellSize);
    return { push: scale(force, toPush), twist: scale(torque, toPush / cellSize) };
  }

  /** The solver measures mass in particles. In kg. */
  #particleMass(): number {
    return (WATER_DENSITY * this.#config.cellSize ** 3) / PARTICLES_PER_CELL;
  }

  #upload(index: number, velocity: Vec3, spin: Vec3): void {
    const slot = this.#slots[index];
    if (!slot) return;
    slot.changedAt = this.#reads;
    slot.seen = null;

    const { collider } = slot;
    const { position, rotation } = inWorld(slot);
    const { cellSize, timeStep, tankOrigin } = this.#config;
    const extent = scale(colliderExtent(collider), 1 / cellSize);
    const body = isLoose(collider) ? massProperties(collider) : null;
    const particleMass = this.#particleMass();
    const inverse = (moment: number) => (particleMass * cellSize ** 2) / moment;

    const data = new StructArray(ColliderLayout);
    data.set(0, {
      center: scale(subtract(position, tankOrigin), 1 / cellSize),
      shape: shapeId(collider),
      extent,
      radius: boundingRadius(collider, extent),
      velocity: scale(velocity, timeStep / cellSize),
      inverseMass: body ? particleMass / body.mass : 0,
      angularVelocity: scale(spin, timeStep),
      rotation,
      inverseInertia: body ? body.inertia.map(inverse) : NONE,
      ...this.#solverForces(slot),
    });
    this.#device.queue.writeBuffer(this.buffer, index * ColliderLayout.size, data.data);
  }

  #applyPoses(data: Float32Array, read: number, time: number): void {
    const { cellSize, tankOrigin, timeStep } = this.#config;
    const { offsets, size } = ColliderLayout;
    this.#slots.forEach((slot, index) => {
      if (!slot || !isLoose(slot.collider) || slot.changedAt >= read) return;
      // The user moved it while the read was on its way. The next update uploads that.
      if (slot.collider.position !== slot.position) return;
      const start = (index * size) / 4;
      const at = (offset: number) => data[start + offset / 4]!;
      const { center, rotation } = offsets;
      slot.collider.position = slot.position = [
        at(center) * cellSize + tankOrigin[0],
        at(center + 4) * cellSize + tankOrigin[1],
        at(center + 8) * cellSize + tankOrigin[2],
      ];
      slot.collider.rotation = slot.rotation = [
        at(rotation),
        at(rotation + 4),
        at(rotation + 8),
        at(rotation + 12),
      ];
      const { velocity, angularVelocity: spin } = offsets;
      const vector = (offset: number): Vec3 => [at(offset), at(offset + 4), at(offset + 8)];
      slot.collider.motion = {
        velocity: scale(vector(velocity), cellSize / timeStep),
        spin: scale(vector(spin), 1 / timeStep),
      };
      slot.seen = { motion: slot.collider.motion, time };
    });
  }
}

/** Where a collider is, also when its own pose is relative to a body. */
function inWorld({ collider, position, rotation }: Slot): { position: Vec3; rotation: Quaternion } {
  const { body } = collider;
  if (!body) return { position, rotation };
  const turn = body.rotation ?? NO_ROTATION;
  return {
    position: add(body.position, rotateVector(turn, position)),
    rotation: multiply(turn, rotation),
  };
}

const EMPTY_SLOT = new ArrayBuffer(ColliderLayout.size);
