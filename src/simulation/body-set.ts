import { SolidsError } from '../errors';
import { Readback } from '../gpu/readback';
import { StructArray } from '../gpu/struct';
import { angularVelocity, NO_ROTATION, rotateVector, type Quaternion } from '../math/quaternion';
import { add, cross, length, scale, subtract, type Vec3 } from '../math/vec3';
import { compoundMass, type Body, type Load } from './body';
import { isLoose, type Collider, type Suspension, type TrackCollider } from './collider';
import { PARTICLES_PER_CELL, type SimulationConfig } from './config';
import {
  AttachmentLayout,
  BodyLayout,
  FIRST_BORROWED,
  MAX_AXLES,
  MAX_BODIES,
  MAX_BORROWED,
  MAX_COLLIDERS,
} from './layouts';
import { poseAt, type Pose, type Sighting } from './pose';

const NONE: Vec3 = [0, 0, 0];
const ATTACHMENTS_SIZE = AttachmentLayout.size * MAX_COLLIDERS;
const BODIES_SIZE = BodyLayout.size * MAX_BODIES;
/** m/s², for how much a weight that a spring carries swings. */
const GRAVITY = 9.81;
/** Metres in one frame. A guided body does not travel further than this, it is put down there. */
const LONGEST_GLIDE = 1;

const SMOOTH = { height: 0, gap: 1 } as const;
/** Coulomb friction of 0 means "not set" on the GPU. */
const NO_FRICTION = 1e-6;

/** Something with a pose that models can move with. */
export interface Posed {
  readonly position: Vec3;
  readonly rotation?: Quaternion;
}

interface Attached {
  readonly collider: Collider;
  position: Vec3;
  rotation: Quaternion;
}

interface Placed {
  readonly body: Body;
  /** Pose the GPU has. A different one on the body means the user moved it. */
  position: Vec3;
  rotation: Quaternion;
  readonly startPosition: Vec3;
  readonly startRotation: Quaternion;
  isGuided: boolean;
  /** Metres, relative to the body. */
  centerOfMass: Vec3;
  /** Number of the last read that began before a pose was set from here, and so has the old one. */
  changedAt: number;
  /** Null until its pose has come back from the GPU. */
  seen: Sighting | null;
}

/**
 * Keeps the GPU's copy of bodies and of what is attached to them in step with the user's objects.
 *
 * The GPU moves the bodies. From here it only gets where each part should be next, and it moves the
 * parts there step by step. Poses and loads are read back.
 */
export class BodySet {
  readonly attachmentBuffer: GPUBuffer;
  readonly bodyBuffer: GPUBuffer;
  readonly #device: GPUDevice;
  readonly #config: SimulationConfig;
  readonly #readback: Readback;
  readonly #attached: (Attached | null)[] = Array.from({ length: MAX_COLLIDERS }, () => null);
  readonly #bodies: (Placed | null)[] = Array.from({ length: MAX_BODIES }, () => null);
  /** Solids of another engine. Their poses come after those of the bodies. */
  #borrowed: readonly (Posed | null)[] = [];
  readonly #borrowedLoads = new WeakMap<Posed, Load>();
  #active = false;
  /** Parts jump to where they are after a restart, instead of being swept there. */
  #isRestarted = false;
  #reads = 0;

  constructor(device: GPUDevice, config: SimulationConfig) {
    this.#device = device;
    this.#config = config;
    const { STORAGE, COPY_DST, COPY_SRC } = GPUBufferUsage;
    const usage = STORAGE | COPY_DST | COPY_SRC;
    this.attachmentBuffer = device.createBuffer({
      label: 'attachments',
      size: ATTACHMENTS_SIZE,
      usage,
    });
    this.bodyBuffer = device.createBuffer({
      label: 'bodies',
      size: BODIES_SIZE + BodyLayout.size * MAX_BORROWED,
      usage,
    });
    this.#readback = new Readback(device, 'body', [
      { buffer: this.attachmentBuffer, size: ATTACHMENTS_SIZE },
      { buffer: this.bodyBuffer, size: BODIES_SIZE },
    ]);
  }

  /** Whether any collider needs the extra work on the GPU. */
  get active(): boolean {
    return this.#active;
  }

  /** Index of the body on the GPU, or -1. */
  indexOf(body: Posed): number {
    const index = this.#bodies.findIndex((placed) => placed?.body === body);
    if (index !== -1) return index;
    const borrowed = this.#borrowed.indexOf(body);
    return borrowed === -1 ? -1 : MAX_BODIES + borrowed;
  }

  /** Call once per frame with the collider in each slot. */
  update(slots: readonly (Collider | null)[], elapsed: number): void {
    const parts = new Map<Body, Collider[]>();
    for (const collider of slots) {
      if (!collider?.body) continue;
      const known = parts.get(collider.body);
      if (known) known.push(collider);
      else parts.set(collider.body, [collider]);
    }
    this.#bodies.forEach((placed, index) => {
      if (placed && !parts.has(placed.body)) this.#bodies[index] = null;
    });
    for (const [body, colliders] of parts) this.#updateBody(body, colliders, elapsed);
    slots.forEach((collider, index) => this.#updateAttachment(collider, index, elapsed));
    this.#active = this.#attached.some((attached) => attached !== null);
    this.#isRestarted = false;
  }

  /** Puts bodies back where they started. */
  reset(): void {
    this.#isRestarted = true;
    for (const placed of this.#bodies) {
      if (!placed) continue;
      placed.body.position = placed.position = placed.startPosition;
      placed.body.rotation = placed.rotation = placed.startRotation;
      this.#uploadPose(placed);
    }
  }

  get #isRead(): boolean {
    return this.#active || this.#borrowed.length > 0;
  }

  /**
   * Takes over the solids of another engine. The GPU follows them from the first step on, but models
   * are drawn before that.
   */
  borrow(solids: readonly (Posed | null)[]): void {
    this.#borrowed = solids;
    solids.forEach((solid, index) => {
      if (solid) this.#writePose(MAX_BODIES + index, solid.position, solid.rotation);
    });
  }

  /** What the material does to a solid of another engine. */
  loadOn(posed: Posed): Load | undefined {
    return this.#borrowedLoads.get(posed);
  }

  /** Records a copy of poses and loads. Call `finishRead` after submitting. */
  recordRead(encoder: GPUCommandEncoder): void {
    if (this.#isRead) this.#readback.record(encoder);
  }

  /** `time` is the simulated second that the copy is from. */
  finishRead(time: number): void {
    const read = ++this.#reads;
    this.#readback.finish((data) => {
      this.#applyLoads(data);
      this.#applyPoses(data, read, time);
    });
  }

  /** Where a body is at a simulated second, or null if only you move it. */
  poseAt(body: Posed, time: number): Pose | null {
    const placed = this.#bodies.find((placed) => placed?.body === body);
    if (!placed?.seen || placed.body.guided || body.position !== placed.position) return null;
    return poseAt(body, placed.seen, time);
  }

  destroy(): void {
    this.attachmentBuffer.destroy();
    this.bodyBuffer.destroy();
    this.#readback.destroy();
  }

  #updateBody(body: Body, parts: readonly Collider[], elapsed: number): void {
    let index = this.indexOf(body);
    if (index === -1) {
      index = this.#bodies.indexOf(null);
      if (index === -1) {
        throw new SolidsError('invalid-option', `At most ${MAX_BODIES} bodies can be used`);
      }
      const { position, rotation = NO_ROTATION } = body;
      const start = { startPosition: position, startRotation: rotation };
      const placed: Placed = {
        body,
        position,
        rotation,
        ...start,
        isGuided: false,
        centerOfMass: NONE,
        changedAt: 0,
        seen: null,
      };
      this.#bodies[index] = placed;
      this.#uploadPose(placed);
    }
    const placed = this.#bodies[index]!;
    const { position, rotation = NO_ROTATION, force = NONE, torque = NONE } = body;
    const isGuided = body.guided === true && !body.parked;
    const before = { position: placed.position, rotation: placed.rotation };
    if (position !== placed.position || rotation !== placed.rotation) {
      placed.position = position;
      placed.rotation = rotation;
      const isFar = length(subtract(position, before.position)) > LONGEST_GLIDE;
      if (!isGuided || isFar) this.#uploadPose(placed);
      if (isFar) placed.isGuided = false;
    }

    const { cellSize, timeStep } = this.#config;
    const { mass, centerOfMass, inverseInertia } = compoundMass(parts);
    placed.centerOfMass = centerOfMass;
    const particle = this.#particleMass();
    const toPush = timeStep ** 2 / (particle * cellSize);
    const values = new StructArray(BodyLayout);
    values.set(0, {
      centerOfMass: scale(centerOfMass, 1 / cellSize),
      // Nothing pushes a body without it.
      inverseMass: body.parked || isGuided ? 0 : particle / mass,
      // Columns of a matrix are padded to four numbers.
      inverseInertia: inverseInertia.flatMap((column) => [
        ...scale(column, particle * cellSize ** 2),
        0,
      ]),
      push: scale(force, toPush),
      twist: scale(torque, toPush / cellSize),
      ...(isGuided && this.#guide(placed.isGuided ? before : placed, placed, elapsed)),
    });
    placed.isGuided = isGuided;
    const { offsets, size } = BodyLayout;
    const start = offsets.centerOfMass;
    this.#write(this.bodyBuffer, index * size + start, values.data, start, size - start);
  }

  /** The way from one pose to the next during a frame. */
  #guide(from: Required<Posed>, to: Required<Posed>, elapsed: number) {
    const { cellSize, timeStep, tankOrigin } = this.#config;
    const perStep = elapsed > 0 ? timeStep / elapsed : 0;
    return {
      guided: 1,
      goal: scale(subtract(from.position, tankOrigin), 1 / cellSize),
      goalRotation: from.rotation,
      push: scale(subtract(to.position, from.position), perStep / cellSize),
      twist: scale(angularVelocity(from.rotation, to.rotation, 1), perStep),
    };
  }

  /** Everything before `centerOfMass`. The GPU changes this part itself. */
  #uploadPose(placed: Placed): void {
    placed.changedAt = this.#reads;
    placed.seen = null;
    this.#writePose(this.#bodies.indexOf(placed), placed.position, placed.rotation);
  }

  #writePose(index: number, position: Vec3, rotation: Quaternion = NO_ROTATION): void {
    const { cellSize, tankOrigin } = this.#config;
    const values = new StructArray(BodyLayout);
    values.set(0, { position: scale(subtract(position, tankOrigin), 1 / cellSize), rotation });
    const { offsets, size } = BodyLayout;
    this.#write(this.bodyBuffer, index * size, values.data, 0, offsets.centerOfMass);
  }

  #updateAttachment(collider: Collider | null, index: number, elapsed: number): void {
    const { size, offsets } = AttachmentLayout;
    const wanted = collider && !isLoose(collider) && isSpecial(collider) ? collider : null;
    let attached = this.#attached[index] ?? null;
    if (!wanted) {
      if (attached) this.#write(this.attachmentBuffer, index * size, new ArrayBuffer(size));
      this.#attached[index] = null;
      return;
    }
    const {
      position,
      rotation = NO_ROTATION,
      body,
      belt = 0,
      friction,
      measureLoad,
      digs = 0,
    } = wanted;
    const isNew = attached?.collider !== wanted || this.#isRestarted;
    if (isNew || !attached) {
      attached = { collider: wanted, position, rotation };
      this.#attached[index] = attached;
    }
    const { cellSize, timeStep } = this.#config;
    const perStep = elapsed > 0 ? timeStep / elapsed : 0;
    const turn = angularVelocity(attached.rotation, rotation, 1);
    const axles = wanted.shape === 'track' ? (wanted.axles ?? []).slice(0, MAX_AXLES) : [];
    const lugs = (wanted.shape === 'track' && wanted.lugs) || SMOOTH;
    const values = new StructArray(AttachmentLayout);
    const offset = scale(position, 1 / cellSize);
    values.set(0, {
      offset,
      body: body ? this.indexOf(body) + 1 : 0,
      rotation,
      friction: friction === undefined ? 0 : Math.max(friction, NO_FRICTION),
      lugs: lugs.height / cellSize,
      lugGap: lugs.gap / cellSize,
      grip: (wanted.shape === 'track' && wanted.grip) || 1,
      belt: (belt * timeStep) / cellSize,
      measured: (body && !body.parked) || measureLoad ? 1 : 0,
      digs: Math.min(Math.max(digs, 0), 1),
      rolls: wanted.shape === 'track' && body && !body.parked && !body.guided ? 1 : 0,
      axles: axles.map((x) => x / cellSize),
      axleCount: axles.length,
      steering: axles.map((_, i) => (wanted.shape === 'track' && wanted.steering?.[i]) || 0),
      ...(wanted.shape === 'track' &&
        wanted.suspension &&
        this.#springs(wanted, wanted.suspension)),
      moveRate: (length(subtract(position, attached.position)) / cellSize) * perStep,
      turnRate: length(turn) * perStep,
      heldOffset: offset,
      heldRotation: rotation,
    });
    attached.position = position;
    attached.rotation = rotation;
    // The GPU keeps track of where the part is by now.
    const bytes = isNew ? size : offsets.heldOffset;
    this.#write(this.attachmentBuffer, index * size, values.data, 0, bytes);
  }

  #springs(
    { engine, brakes }: TrackCollider,
    { load, sag, droop, bump, damping, wheelMass }: Suspension,
  ) {
    const { cellSize, timeStep } = this.#config;
    const particle = this.#particleMass();
    const toPush = timeStep ** 2 / (particle * cellSize);
    const rates = load.map((weight) => weight / sag);
    const critical = load.map((weight, i) => 2 * Math.sqrt((rates[i]! * weight) / GRAVITY));
    const strongest = Math.max(...(engine?.force ?? [0]).map(Math.abs), 1);
    const toSpeed = timeStep / cellSize;
    return {
      isSprung: 1,
      springLoad: scaled(load, toPush),
      springRate: scaled(rates, timeStep ** 2 / particle),
      damping: scaled(critical, (damping * timeStep) / particle),
      droop: droop / cellSize,
      bump: bump / cellSize,
      wheelMass: wheelMass / particle,
      drive: scaled(engine?.force ?? [], toPush),
      brakes: scaled(brakes ?? [], toPush),
      fullSpeed: ((engine?.power ?? 0) / strongest) * toSpeed,
      topSpeed: (engine?.topSpeed ?? 0) * toSpeed,
    };
  }

  #applyLoads(data: Float32Array): void {
    const { cellSize, timeStep } = this.#config;
    const { offsets, size } = AttachmentLayout;
    const newtons = (this.#particleMass() * cellSize) / timeStep ** 2;
    const loadAt = (index: number): Load => {
      const read = (offset: number, unit: number) =>
        scale(vectorAt(data, (index * size + offset) / 4), unit);
      return {
        force: read(offsets.force, newtons),
        torque: read(offsets.torque, newtons * cellSize),
      };
    };
    this.#attached.forEach((attached, index) => {
      if (!attached) return;
      const { collider } = attached;
      collider.load = loadAt(index);
      if (collider.shape !== 'track' || !collider.suspension) return;
      const start = (index * size) / 4;
      collider.wheels = (collider.axles ?? []).slice(0, MAX_AXLES).map((_, i) => ({
        rise: data[start + offsets.rise / 4 + i]! * cellSize,
        speed: (data[start + offsets.rim / 4 + i]! * cellSize) / timeStep,
      }));
    });
    this.#borrowed.forEach((posed, index) => {
      if (posed) this.#borrowedLoads.set(posed, loadAt(FIRST_BORROWED + index));
    });
  }

  #applyPoses(data: Float32Array, read: number, time: number): void {
    const { cellSize, tankOrigin, timeStep } = this.#config;
    const { offsets, size } = BodyLayout;
    this.#bodies.forEach((placed, index) => {
      if (!placed || placed.changedAt >= read) return;
      const start = (ATTACHMENTS_SIZE + index * size) / 4;
      const at = (offset: number, unit: number) => scale(vectorAt(data, start + offset / 4), unit);
      const turn = start + offsets.rotation / 4;
      const rotation: Quaternion = [data[turn]!, data[turn + 1]!, data[turn + 2]!, data[turn + 3]!];
      const spin = at(offsets.spin, 1 / timeStep);
      const ofMass = at(offsets.velocity, cellSize / timeStep);
      // The place that the pose is about swings around the centre of mass.
      const swing = cross(spin, rotateVector(rotation, placed.centerOfMass));
      const motion = { velocity: subtract(ofMass, swing), spin };
      placed.body.motion = motion;
      // The user moved it while the read was on its way. The next update uploads that.
      if (placed.body.guided || placed.body.position !== placed.position) return;
      placed.body.position = placed.position = add(at(offsets.position, cellSize), tankOrigin);
      placed.body.rotation = placed.rotation = rotation;
      placed.seen = { motion, time };
    });
  }

  #write(buffer: GPUBuffer, at: number, data: ArrayBuffer, from = 0, bytes = data.byteLength) {
    this.#device.queue.writeBuffer(buffer, at, data, from, bytes);
  }

  /** The solver measures mass in particles of water. In kg. */
  #particleMass(): number {
    return (1000 * this.#config.cellSize ** 3) / PARTICLES_PER_CELL;
  }
}

/** For up to four axles. */
const scaled = (values: readonly number[], by: number): number[] =>
  Array.from({ length: MAX_AXLES }, (_, i) => (values[i] ?? 0) * by);

/** Whether a collider uses anything that plain ones do not have. */
const isSpecial = ({ body, belt, friction, measureLoad }: Collider): boolean =>
  body !== undefined || belt !== undefined || friction !== undefined || measureLoad === true;

const vectorAt = (data: Float32Array, start: number): Vec3 => [
  data[start]!,
  data[start + 1]!,
  data[start + 2]!,
];
