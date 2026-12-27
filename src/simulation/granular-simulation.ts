import { StructArray } from '../gpu/struct';
import type { StageTimings } from '../gpu/timings';
import { scale, type Vec3 } from '../math/vec3';
import { CellSorter } from './cell-sorter';
import type { Collider } from './collider';
import { ColliderSet } from './collider-set';
import { PARTICLES_PER_CELL, SHEAR_SHARE, worldToGrid, type SimulationConfig } from './config';
import {
  BLOCK_SIZE,
  colliderStructWgsl,
  MAX_COLLIDERS,
  MAX_MATERIALS,
  MaterialLayout,
  materialWgsl,
  PACKED_PARTICLE_WORDS,
  particleBytes,
  ParticleLayout,
  particleWgsl,
  SimulationParams,
  storeColliderWgsl,
} from './layouts';
import { toSolverMaterial, type Material } from './material';
import type { Ground, Seeds } from './seeding';
import accumulatorWgsl from './shaders/accumulator.wgsl?raw';
import colliderWgsl from './shaders/collider.wgsl?raw';
import coupleWaterWgsl from './shaders/couple-water.wgsl?raw';
import disturbBlocksWgsl from './shaders/disturb-blocks.wgsl?raw';
import gridToParticlesWgsl from './shaders/grid-to-particles.wgsl?raw';
import gridWgsl from './shaders/grid.wgsl?raw';
import kernelWgsl from './shaders/kernel.wgsl?raw';
import moveCollidersWgsl from './shaders/move-colliders.wgsl?raw';
import particlesToGridWgsl from './shaders/particles-to-grid.wgsl?raw';
import reactionWgsl from './shaders/reaction.wgsl?raw';
import sleepBlocksWgsl from './shaders/sleep-blocks.wgsl?raw';
import updateGridWgsl from './shaders/update-grid.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

/** Pushes the material around a ray, like dragging a stick through it. World units. */
export interface Stir {
  readonly origin: Vec3;
  /** Unit length. */
  readonly direction: Vec3;
  readonly velocity: Vec3;
  readonly radius: number;
}

/** What another solver on the same grid shares with this one. */
export interface SharedSolver {
  /** One vec4f per cell: velocity in xyz and mass in w, in cells, substeps and water particles. */
  readonly gridBuffer: GPUBuffer;
  readonly colliderBuffer: GPUBuffer;
  readonly reactionBuffer: GPUBuffer;
  /** WGSL that declares `Collider`, `loadCollider`, `colliderSurface` and so on. */
  readonly colliderWgsl: string;
  /** WGSL that declares `Reaction` and `REACTION_SCALE`. */
  readonly reactionWgsl: string;
}

export interface SolverOptions {
  readonly materials: readonly Material[];
  /** Solid ground under the particles, or none for just the tank floor. */
  readonly ground?: Ground;
  readonly floor?: 'rough' | 'smooth';
  readonly colliderFriction?: number;
  /** Seconds for damp material to dry. */
  readonly dryingTime?: number;
  /** Lets material that rests stop costing time. */
  readonly sleep?: boolean;
  /** m/s. Slower than this counts as resting. */
  readonly sleepSpeed?: number;
  /** Frames between two sorts, or 0 for never. */
  readonly sortEvery?: number;
  readonly packParticles?: boolean;
  readonly shared?: SharedSolver;
  /** With `shared`: how fast water sinks into the material, in m/s. */
  readonly seepage?: number;
  /** With `shared`: speed of water that starts to carry resting grains away, in m/s. */
  readonly erosionSpeed?: number;
}

const ACCUMULATOR_CELL_BYTES = 16;
const GRID_CELL_BYTES = 16;
const REACTION_BYTES = 24;

/** Seconds for stirred material to catch up with the pointer. */
const STIR_RESPONSE_SECONDS = 0.02;

/** Material moves less than a block in this many substeps, so it cannot run into a sleeping one. */
const SUBSTEPS_PER_SLEEP_CHECK = 4;
/** Seconds without movement before a block falls asleep. */
const SLEEP_DELAY_SECONDS = 0.4;
const DEFAULT_SLEEP_SPEED = 0.02;
/** How quickly friction stops material that hardly moves. */
const SETTLING_SECONDS = 0.08;

/** With more new particles than this at once, it is easier to wake everything. */
const MAX_WOKEN_BLOCKS = 64;

const AWAKE = 2;

const ONE_AS_HALF = 0x3c00;

export interface NewParticles {
  /** Packed xyz world positions. */
  readonly positions: Float32Array;
  /** Index into the materials, for all or for each. */
  readonly material: number | Uint8Array;
  readonly wetness?: number | Float32Array;
  readonly velocity?: Vec3;
  /** Elastic strain along each axis, packed as xyz. */
  readonly strain?: Float32Array;
}

/**
 * MLS-MPM solver for granular material. Knows nothing about rendering or the DOM.
 *
 * Works like `FluidSimulation` in webgpu-water-physics, with the same units, grid and colliders.
 * What differs is the material: grains keep an elastic strain, and friction limits how much load
 * that strain can carry. See docs/architecture.md.
 */
export class GranularSimulation {
  readonly particleBuffer: GPUBuffer;
  readonly paramsBuffer: GPUBuffer;
  readonly materialBuffer: GPUBuffer;
  readonly groundBuffer: GPUBuffer;
  /** Null when another solver owns the colliders. */
  readonly colliders: ColliderSet | null;
  readonly colliderBuffer: GPUBuffer;
  readonly packed: boolean;
  readonly hasGround: boolean;
  /** WGSL constants that grid.wgsl and the kernel need. */
  readonly constantsWgsl: string;
  readonly cellCount: number;
  readonly materials: readonly Material[];

  readonly #params = new StructArray(SimulationParams);
  readonly #ownBuffers: GPUBuffer[] = [];
  readonly #restlessness: GPUBuffer;
  readonly #blockStates: GPUBuffer;
  readonly #blockCount: Vec3;
  readonly #sleepDelay: number;
  readonly #sleeps: boolean;
  readonly #sortEvery: number;
  readonly #sorter: CellSorter | null;
  readonly #stages: {
    readonly particlesToGrid: Stage;
    readonly updateGrid: Stage;
    readonly moveColliders: Stage | null;
    readonly coupleWater: Stage | null;
    readonly gridToParticles: Stage;
    readonly disturbBlocks: Stage;
    readonly sleepBlocks: Stage;
  };
  #particleCount = 0;
  #substep = 0;
  #frame = 0;
  #gravity: Vec3 = [0, 0, 0];
  #known: readonly unknown[] = [];
  #random = 1;

  constructor(
    readonly device: GPUDevice,
    readonly config: SimulationConfig,
    options: SolverOptions,
  ) {
    const { gridSize, maxParticles, cellSize, timeStep } = config;
    const { shared } = options;
    this.materials = options.materials;
    this.packed = options.packParticles ?? true;
    this.hasGround = options.ground !== undefined;
    this.#sleeps = options.sleep ?? true;
    this.#sortEvery = options.sortEvery ?? 12;
    this.cellCount = gridSize[0] * gridSize[1] * gridSize[2];
    this.#blockCount = gridSize.map((n) => Math.ceil(n / BLOCK_SIZE)) as unknown as Vec3;
    const blocks = this.#blockCount[0] * this.#blockCount[1] * this.#blockCount[2];

    const { STORAGE, UNIFORM, COPY_DST, COPY_SRC } = GPUBufferUsage;
    const createBuffer = (label: string, size: number, usage: GPUBufferUsageFlags) => {
      const buffer = device.createBuffer({ label, size, usage });
      this.#ownBuffers.push(buffer);
      return buffer;
    };
    this.particleBuffer = createBuffer(
      'grains',
      maxParticles * particleBytes(this.packed),
      STORAGE | COPY_DST | COPY_SRC,
    );
    const cells = this.cellCount;
    const accumulator = createBuffer('grain accumulator', cells * ACCUMULATOR_CELL_BYTES, STORAGE);
    const grid = createBuffer('grain grid', cells * GRID_CELL_BYTES, STORAGE | COPY_DST);
    const moisture = createBuffer('moisture', cells * 4, STORAGE);
    this.paramsBuffer = createBuffer('grain params', SimulationParams.size, UNIFORM | COPY_DST);
    this.materialBuffer = createBuffer(
      'materials',
      MaterialLayout.size * MAX_MATERIALS,
      UNIFORM | COPY_DST,
    );
    this.groundBuffer = createBuffer('ground', gridSize[0] * gridSize[2] * 8, STORAGE | COPY_DST);
    this.#restlessness = createBuffer('restlessness', blocks * 4, STORAGE | COPY_DST);
    this.#blockStates = createBuffer('block states', blocks * 4, STORAGE | COPY_DST | COPY_SRC);
    device.queue.writeBuffer(this.#blockStates, 0, new Uint32Array(blocks).fill(AWAKE));

    let reactions: GPUBuffer;
    if (shared) {
      this.colliders = null;
      this.colliderBuffer = shared.colliderBuffer;
      reactions = shared.reactionBuffer;
    } else {
      this.colliders = new ColliderSet(device, config);
      this.colliderBuffer = this.colliders.buffer;
      reactions = createBuffer('collider reactions', MAX_COLLIDERS * REACTION_BYTES, STORAGE);
    }

    this.#sleepDelay = Math.max(
      Math.round(SLEEP_DELAY_SECONDS / (timeStep * SUBSTEPS_PER_SLEEP_CHECK)),
      2,
    );
    const drySeconds = options.dryingTime ?? 60;
    const seepage = Math.max(options.seepage ?? 0.003, 1e-6);
    this.#params.set(0, {
      gridSize,
      stiffness: config.stiffness,
      timeStep,
      cellSize,
      isLooped: config.isLooped ? 1 : 0,
      isFloorRough: options.floor === 'smooth' ? 0 : 1,
      colliderFriction: options.colliderFriction ?? 0.5,
      blockCount: this.#blockCount,
      sleepSpeed: ((options.sleepSpeed ?? DEFAULT_SLEEP_SPEED) * timeStep) / cellSize,
      settling: 1 - Math.exp(-timeStep / SETTLING_SECONDS),
      sleepDelay: this.#sleepDelay,
      drying: Number.isFinite(drySeconds)
        ? 1 - Math.exp(-timeStep / Math.max(drySeconds, 0.01))
        : 0,
      // Water that sinks at a constant speed has a drag that equals its weight.
      drag: (9.81 / seepage) * timeStep,
      erosionSpeed: ((options.erosionSpeed ?? 0.25) * timeStep) / cellSize,
    });
    this.#uploadMaterials();
    this.#uploadGround(options.ground);

    this.constantsWgsl = [
      `const PARTICLES_PER_CELL = ${PARTICLES_PER_CELL}.0;`,
      `const SHEAR_SHARE = ${SHEAR_SHARE};`,
      `const BLOCK_SIZE = ${BLOCK_SIZE}u;\n`,
    ].join('\n');
    const base = [this.constantsWgsl, gridWgsl];
    const colliderModule = shared ? [shared.colliderWgsl] : [colliderStructWgsl, colliderWgsl];
    const reactionModule = shared?.reactionWgsl ?? reactionWgsl;
    const { paramsBuffer, particleBuffer, colliderBuffer, groundBuffer, materialBuffer } = this;
    this.#stages = {
      particlesToGrid: createStage(
        device,
        'grains to grid',
        [
          ...base,
          particleWgsl(this.packed),
          materialWgsl,
          kernelWgsl,
          accumulatorWgsl,
          particlesToGridWgsl,
        ],
        [paramsBuffer, particleBuffer, accumulator, this.#blockStates, materialBuffer],
      ),
      updateGrid: createStage(
        device,
        'update grain grid',
        [...base, ...colliderModule, accumulatorWgsl, reactionModule, updateGridWgsl],
        [
          paramsBuffer,
          accumulator,
          grid,
          colliderBuffer,
          reactions,
          this.#blockStates,
          groundBuffer,
        ],
      ),
      moveColliders: shared
        ? null
        : createStage(
            device,
            'move colliders',
            [...colliderModule, storeColliderWgsl, reactionModule, moveCollidersWgsl],
            [paramsBuffer, colliderBuffer, reactions],
          ),
      coupleWater: shared
        ? createStage(
            device,
            'couple water',
            [...base, coupleWaterWgsl],
            [
              paramsBuffer,
              shared.gridBuffer,
              grid,
              moisture,
              this.#blockStates,
              this.#restlessness,
              groundBuffer,
            ],
          )
        : null,
      gridToParticles: createStage(
        device,
        'grid to grains',
        [
          ...base,
          ...colliderModule,
          particleWgsl(this.packed, true),
          materialWgsl,
          kernelWgsl,
          gridToParticlesWgsl,
        ],
        [
          paramsBuffer,
          particleBuffer,
          grid,
          colliderBuffer,
          this.#blockStates,
          groundBuffer,
          moisture,
          materialBuffer,
          this.#restlessness,
        ],
      ),
      disturbBlocks: createStage(
        device,
        'disturb blocks',
        [this.constantsWgsl, ...colliderModule, disturbBlocksWgsl],
        [paramsBuffer, this.#restlessness, colliderBuffer],
      ),
      sleepBlocks: createStage(
        device,
        'sleep blocks',
        [...base, sleepBlocksWgsl],
        [paramsBuffer, this.#restlessness, this.#blockStates],
      ),
    };
    this.#sorter =
      this.#sortEvery > 0
        ? new CellSorter(device, {
            params: paramsBuffer,
            particles: particleBuffer,
            packed: this.packed,
            cellCount: cells,
            constants: this.constantsWgsl,
          })
        : null;
    this.wake();
  }

  get particleCount(): number {
    return this.#particleCount;
  }

  /** How many more particles fit. */
  get room(): number {
    return this.config.maxParticles - this.#particleCount;
  }

  /** State of each block: 0 asleep, 1 next to something moving, 2 awake. */
  get blockStates(): GPUBuffer {
    return this.#blockStates;
  }

  /** Adds the starting material together with the strain that lets it rest from the first moment. */
  addSeeds(seeds: Seeds, strain?: Float32Array): void {
    this.addParticles({
      positions: seeds.positions,
      material: seeds.materials,
      wetness: seeds.wetness,
      strain,
    });
  }

  /** Particles that no longer fit are left out. */
  addParticles(added: NewParticles): void {
    const { positions, material, wetness = 0, velocity = [0, 0, 0], strain } = added;
    const count = Math.min(positions.length / 3, this.room);
    if (count === 0) return;

    // Written directly instead of through StructArray, since there can be millions.
    const { tankOrigin, cellSize } = this.config;
    const speed = this.#toSolverVelocity(velocity);
    const stride = particleBytes(this.packed) / 4;
    const floats = new Float32Array(count * stride);
    const words = new Uint32Array(floats.buffer);
    const { offsets } = ParticleLayout;
    const at = this.packed
      ? { velocity: 3, strain: 6, wetness: 13 }
      : {
          velocity: offsets.velocity / 4,
          strain: offsets.strain / 4,
          wetness: offsets.wetness / 4,
        };
    const woken = new Set<number>();
    for (let i = 0; i < count; i++) {
      const start = i * stride;
      let block = 0;
      let blockStride = 1;
      for (let axis = 0; axis < 3; axis++) {
        const cell = (positions[i * 3 + axis]! - tankOrigin[axis]!) / cellSize;
        floats[start + axis] = cell;
        floats[start + at.velocity + axis] = speed[axis]!;
        floats[start + at.strain + axis] = strain?.[i * 3 + axis] ?? 0;
        const blocks = this.#blockCount[axis]!;
        block += blockStride * Math.min(Math.max(Math.floor(cell / BLOCK_SIZE), 0), blocks - 1);
        blockStride *= blocks;
      }
      if (woken.size <= MAX_WOKEN_BLOCKS) woken.add(block);
      floats[start + at.wetness] = typeof wetness === 'number' ? wetness : wetness[i]!;
      const kind =
        (typeof material === 'number' ? material : material[i]!) | (this.#nextRandom() << 4);
      if (this.packed) {
        words[start + 18] = ONE_AS_HALF << 16;
        // Full bond in the upper half.
        words[start + PACKED_PARTICLE_WORDS - 1] = kind | (0xffff << 16);
      } else {
        floats[start + offsets.density / 4] = 1;
        floats[start + offsets.bond / 4] = 1;
        words[start + offsets.kind / 4] = kind;
      }
    }
    this.device.queue.writeBuffer(this.particleBuffer, this.#particleCount * stride * 4, floats);
    this.#particleCount += count;

    if (woken.size > MAX_WOKEN_BLOCKS) {
      this.wake();
      return;
    }
    const delay = new Uint32Array([this.#sleepDelay]);
    for (const block of woken) this.device.queue.writeBuffer(this.#restlessness, block * 4, delay);
  }

  clear(): void {
    this.#particleCount = 0;
    this.#random = 1;
    this.wake();
  }

  /** Makes everything move freely again until it comes to rest. */
  wake(): void {
    const data = new Uint32Array(this.#restlessness.size / 4).fill(this.#sleepDelay);
    this.device.queue.writeBuffer(this.#restlessness, 0, data);
  }

  setGravity(gravity: Vec3): void {
    if (gravity.every((value, axis) => value === this.#gravity[axis])) return;
    this.#gravity = gravity;
    const { timeStep, cellSize } = this.config;
    this.#params.set(0, { gravity: scale(gravity, timeStep ** 2 / cellSize) });
    this.wake();
  }

  setStir(stir: Stir | null): void {
    if (!stir) {
      this.#params.set(0, { stirStrength: 0 });
      return;
    }
    this.#params.set(0, {
      stirOrigin: worldToGrid(this.config, stir.origin),
      stirDirection: stir.direction,
      stirRadius: stir.radius / this.config.cellSize,
      stirVelocity: this.#toSolverVelocity(stir.velocity),
      stirStrength: 1 - Math.exp(-this.config.timeStep / STIR_RESPONSE_SECONDS),
    });
  }

  /** Call once per frame. `elapsed` is used to work out how fast each collider is moving. */
  setColliders(colliders: readonly Collider[], elapsed: number): void {
    this.noticeColliders(colliders);
    this.colliders?.update(colliders, elapsed);
  }

  /** Wakes the material when a collider comes or goes, since it may have been holding something. */
  noticeColliders(colliders: readonly unknown[]): void {
    const same =
      colliders.length === this.#known.length &&
      colliders.every((collider, i) => collider === this.#known[i]);
    if (same) return;
    this.#known = [...colliders];
    this.wake();
  }

  /** Records `substeps` steps of `config.timeStep` seconds each. */
  step(encoder: GPUCommandEncoder, substeps: number, timings?: StageTimings): void {
    if (substeps === 0) return;
    this.beginFrame(encoder, timings);
    const pass = encoder.beginComputePass({
      label: 'granular simulation',
      ...timings?.pass('solver'),
    });
    for (let i = 0; i < substeps; i++) {
      this.substep(pass);
      if (this.#stages.moveColliders) runStage(pass, this.#stages.moveColliders);
      this.finishSubstep(pass);
    }
    pass.end();
  }

  /** Uploads the settings and sorts the particles when it is time to. */
  beginFrame(encoder: GPUCommandEncoder, timings?: StageTimings): void {
    this.#params.set(0, { particleCount: this.#particleCount });
    this.device.queue.writeBuffer(this.paramsBuffer, 0, this.#params.data);
    if (this.#sorter && this.#particleCount > 0 && this.#frame++ % this.#sortEvery === 0) {
      this.#sorter.record(encoder, this.#particleCount, timings?.pass('sort'));
    }
  }

  /** First half of a substep: forces on the grid, and the exchange with water if there is any. */
  substep(pass: GPUComputePassEncoder): void {
    const stages = this.#stages;
    if (this.#sleeps && this.#substep++ % SUBSTEPS_PER_SLEEP_CHECK === 0) {
      runStage(pass, stages.disturbBlocks, this.#restlessness.size / 4);
      runStage(pass, stages.sleepBlocks, this.#blockStates.size / 4);
    }
    if (this.#particleCount > 0) runStage(pass, stages.particlesToGrid, this.#particleCount);
    runStage(pass, stages.updateGrid, this.cellCount);
    if (stages.coupleWater) runStage(pass, stages.coupleWater, this.cellCount);
  }

  /** Second half: the particles follow the grid. */
  finishSubstep(pass: GPUComputePassEncoder): void {
    if (this.#particleCount > 0) {
      runStage(pass, this.#stages.gridToParticles, this.#particleCount);
    }
  }

  destroy(): void {
    for (const buffer of this.#ownBuffers) buffer.destroy();
    this.#sorter?.destroy();
    this.colliders?.destroy();
  }

  #uploadMaterials(): void {
    const data = new StructArray(MaterialLayout, MAX_MATERIALS);
    this.materials.forEach((material, index) => {
      data.set(index, { ...toSolverMaterial(material, this.config) });
    });
    this.device.queue.writeBuffer(this.materialBuffer, 0, data.data);
  }

  #uploadGround(ground?: Ground): void {
    if (!ground) return;
    const { gridSize, cellSize, tankOrigin } = this.config;
    const data = new Float32Array(gridSize[0] * gridSize[2] * 2);
    for (let z = 0; z < gridSize[2]; z++) {
      for (let x = 0; x < gridSize[0]; x++) {
        const { height, material } = ground(
          tankOrigin[0] + (x + 0.5) * cellSize,
          tankOrigin[2] + (z + 0.5) * cellSize,
        );
        data.set([height / cellSize, material], (x + gridSize[0] * z) * 2);
      }
    }
    this.device.queue.writeBuffer(this.groundBuffer, 0, data);
  }

  /** 12 bits that stay with a particle for good, so its grains look the same every frame. */
  #nextRandom(): number {
    this.#random = Math.imul(this.#random, 1103515245) + 12345;
    return (this.#random >>> 16) & 0xfff;
  }

  #toSolverVelocity(velocity: Vec3): Vec3 {
    return scale(velocity, this.config.timeStep / this.config.cellSize);
  }
}
