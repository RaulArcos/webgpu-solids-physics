import { ActiveWork, LISTING_BYTES, listingWgsl } from './active-work';
import { SolidsError } from '../errors';
import { StructArray } from '../gpu/struct';
import type { StageTimings } from '../gpu/timings';
import { scale, type Vec3 } from '../math/vec3';
import { CellSorter } from './cell-sorter';
import type { Collider } from './collider';
import { ColliderSet } from './collider-set';
import { PARTICLES_PER_CELL, SHEAR_SHARE, worldToGrid, type SimulationConfig } from './config';
import {
  attachmentWgsl,
  AttachmentLayout,
  BLOCK_SIZE,
  bodyWgsl,
  colliderStructWgsl,
  FIRST_BORROWED,
  grainColliderWgsl,
  MAX_BORROWED,
  MAX_BODIES,
  MAX_COLLIDERS,
  MAX_MATERIALS,
  MaterialLayout,
  materialWgsl,
  particleBytes,
  particleFormat,
  ParticleLayout,
  particleWgsl,
  particleWord,
  SimulationParams,
  storeColliderWgsl,
} from './layouts';
import type { Posed } from './body-set';
import { Footing, footingWgsl } from './footing';
import { LivingLand, type HeldBox, type LandOptions, type SeabedPicture } from './living-land';
import { SHAPE_IDS } from './collider';
import { toSolverMaterial, type Material } from './material';
import type { Ground, Seeds } from './seeding';
import accumulatorWgsl from './shaders/accumulator.wgsl?raw';
import beltWgsl from './shaders/belt.wgsl?raw';
import borrowCollidersWgsl from './shaders/borrow-colliders.wgsl?raw';
import colliderWgsl from './shaders/collider.wgsl?raw';
import coupleWaterWgsl from './shaders/couple-water.wgsl?raw';
import enterBlocksWgsl from './shaders/enter-blocks.wgsl?raw';
import disturbBlocksWgsl from './shaders/disturb-blocks.wgsl?raw';
import gridToParticlesWgsl from './shaders/grid-to-particles.wgsl?raw';
import gridWgsl from './shaders/grid.wgsl?raw';
import kernelWgsl from './shaders/kernel.wgsl?raw';
import moveBodiesWgsl from './shaders/move-bodies.wgsl?raw';
import moveCollidersWgsl from './shaders/move-colliders.wgsl?raw';
import particlesToGridWgsl from './shaders/particles-to-grid.wgsl?raw';
import reactionWgsl from './shaders/reaction.wgsl?raw';
import returnReactionsWgsl from './shaders/return-reactions.wgsl?raw';
import sleepBlocksWgsl from './shaders/sleep-blocks.wgsl?raw';
import rollOnWheelsWgsl from './shaders/roll-on-wheels.wgsl?raw';
import standOnSoilWgsl from './shaders/stand-on-soil.wgsl?raw';
import takeReactionWgsl from './shaders/take-reaction.wgsl?raw';
import windowEdgeWgsl from './shaders/window-edge.wgsl?raw';
import updateGridWgsl from './shaders/update-grid.wgsl?raw';
import { createStage, runStage, runWorkgroups, type Stage } from './stage';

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
  /** WGSL that declares `Collider`, `loadCollider`, `MAX_COLLIDERS` and so on. */
  readonly colliderWgsl: string;
  /** WGSL that declares `Reaction` and `REACTION_SCALE`. */
  readonly reactionWgsl: string;
}

/** A collider of the other solver, as far as this one has to know it. */
export interface BorrowedCollider extends Posed {
  /** Not there for the grains. */
  readonly waterOnly?: boolean;
  /** A box that grains can lie in. */
  readonly hollow?: boolean;
  readonly visible?: boolean;
  readonly color?: string;
}

/** What a borrowed collider is for the grains, in the shaders. Others are the id of a shape. */
const BORROWED_AS = { nothing: 0, itself: 0xffff } as const;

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
  /** With `sleep`: goes only through what is awake, instead of asking everything. */
  readonly activeLists?: boolean;
  /** Frames between two sorts, or 0 for never. */
  readonly sortEvery?: number;
  readonly packParticles?: boolean;
  readonly shared?: SharedSolver;
  /** With `shared`: ground that turns into grains where they are needed. Replaces `ground`. */
  readonly land?: LandOptions;
  /** With `land`: where the water looks up what is land. */
  readonly seabed?: SeabedPicture;
  /** With `shared`: steps of this solver in each step of the other one. */
  readonly stepsPerWaterStep?: number;
  /** With `shared`: how fast water sinks into the material, in m/s. */
  readonly seepage?: number;
  /** With `shared`: speed of water that starts to carry resting grains away, in m/s. */
  readonly erosionSpeed?: number;
}

const ACCUMULATOR_CELL_BYTES = 16;
const GRID_CELL_BYTES = 16;
const REACTION_BYTES = 24;
/** The same as in reaction.wgsl. */
const REACTION_SCALE = 16384;

/** Seconds for stirred material to catch up with the pointer. */
const STIR_RESPONSE_SECONDS = 0.02;

/** Material moves less than a block in this many substeps, so it cannot run into a sleeping one. */
const SUBSTEPS_PER_SLEEP_CHECK = 4;
/** Seconds over which the loads on solids of the water are averaged. They bob up and down. */
const LOAD_SECONDS = 0.5;
/** Seconds without movement before a block falls asleep. */
const SLEEP_DELAY_SECONDS = 0.4;
const DEFAULT_SLEEP_SPEED = 0.02;
/**
 * Restlessness counts the checks until a block may sleep. This bit says that something solid or the
 * pointer is at it right now, whether or not its material moves.
 */
const TOUCHED = 0x80000000;
/** The two bits from here on count the checks until a block that just came into the window may sleep. */
const ENTERING = 0x10000000;
/** The rest of them. */
const RESTLESS = ENTERING - 1;
/** How quickly friction stops material that hardly moves. */
const SETTLING_SECONDS = 0.08;

/** Longest time between two looks at what has become of the ground. Shorter than `SLEEP_DELAY_SECONDS`. */
const SURVEY_SECONDS = 0.3;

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
  readonly colliders: ColliderSet;
  readonly colliderBuffer: GPUBuffer;
  readonly packed: boolean;
  readonly hasGround: boolean;
  /** WGSL constants that grid.wgsl and the kernel need. */
  readonly constantsWgsl: string;
  readonly cellCount: number;
  /** Blocks of the grid. */
  readonly blockTotal: number;
  readonly materials: readonly Material[];

  readonly #params = new StructArray(SimulationParams);
  readonly #ownBuffers: GPUBuffer[] = [];
  readonly #restlessness: GPUBuffer;
  readonly #blockStates: GPUBuffer;
  readonly #blockCount: Vec3;
  readonly #sleepDelay: number;
  readonly #sleeps: boolean;
  /** Null when every substep goes through everything. */
  readonly #active: ActiveWork | null;
  /** Particles were added or changed places in memory since the lists were made. */
  #listsAreOld = true;
  readonly #sortEvery: number;
  readonly #sorter: CellSorter | null;
  /** Null when all of the material is made of grains from the start. */
  readonly land: LivingLand | null;
  /** The settings for after the window has moved. */
  readonly #nextParams: GPUBuffer;
  readonly #footing: Footing;
  readonly #stages: {
    readonly particlesToGrid: Stage;
    readonly updateGrid: Stage;
    readonly moveColliders: Stage;
    readonly moveBodies: Stage;
    /** Null without another solver. */
    readonly coupling: {
      readonly borrowColliders: Stage;
      /** In all but the last of the steps that make up one of the water. */
      readonly coupleAwake: Stage;
      readonly coupleAll: Stage;
      readonly returnReactions: Stage;
    } | null;
    readonly gridToParticles: Stage;
    readonly disturbBlocks: Stage;
    readonly sleepBlocks: Stage;
    readonly enterBlocks: Stage;
  };
  readonly #roles: GPUBuffer | null = null;
  readonly #groundAt: Ground | undefined;
  /** Height in cells and material of each column, in the order in which they are stored. */
  readonly #ground: Float32Array<ArrayBuffer>;
  /** Lowest cell that the grid covers. */
  #origin: Vec3 = [0, 0, 0];
  #hasMoved = false;
  /** Where the grid was before the last move. */
  #previousOrigin: Vec3 = [0, 0, 0];
  /** Substep and focus of the last survey. */
  #surveyed = 0;
  #focus: readonly [x: number, z: number] = [0, 0];
  #surveyIsDue = true;
  #borrowed: readonly (BorrowedCollider | null)[] = [];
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
    const { shared, land } = options;
    if (land && !shared) throw new SolidsError('invalid-option', 'Living ground needs water');
    this.materials = options.materials;
    this.packed = options.packParticles ?? true;
    this.hasGround = options.ground !== undefined || land !== undefined;
    this.#sleeps = options.sleep ?? true;
    this.#sortEvery = options.sortEvery ?? 12;
    // Sorting is also what makes room for new grains.
    if (land && this.#sortEvery < 1) this.#sortEvery = 12;
    this.cellCount = gridSize[0] * gridSize[1] * gridSize[2];
    this.#blockCount = gridSize.map((n) => Math.ceil(n / BLOCK_SIZE)) as unknown as Vec3;
    const blocks = this.#blockCount[0] * this.#blockCount[1] * this.#blockCount[2];
    this.blockTotal = blocks;
    this.#groundAt = options.ground;
    this.#ground = new Float32Array(gridSize[0] * gridSize[2] * 2);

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
    this.#nextParams = createBuffer(
      'next grain params',
      SimulationParams.size,
      COPY_SRC | COPY_DST,
    );
    this.materialBuffer = createBuffer(
      'materials',
      MaterialLayout.size * MAX_MATERIALS,
      UNIFORM | COPY_DST,
    );
    this.groundBuffer = createBuffer('ground', gridSize[0] * gridSize[2] * 8, STORAGE | COPY_DST);
    this.#restlessness = createBuffer('restlessness', blocks * 4, STORAGE | COPY_DST);
    this.#blockStates = createBuffer('block states', blocks * 4, STORAGE | COPY_DST | COPY_SRC);
    device.queue.writeBuffer(this.#blockStates, 0, new Uint32Array(blocks).fill(AWAKE));

    const ownSlots = shared ? FIRST_BORROWED : MAX_COLLIDERS;
    this.colliders = new ColliderSet(device, config, ownSlots);
    this.colliderBuffer = this.colliders.buffer;
    const { attachmentBuffer: attachments, bodyBuffer } = this.colliders.bodies;
    const reactions = createBuffer('grain reactions', MAX_COLLIDERS * REACTION_BYTES, STORAGE);

    this.#sleepDelay = Math.max(
      Math.round(SLEEP_DELAY_SECONDS / (timeStep * SUBSTEPS_PER_SLEEP_CHECK)),
      2,
    );
    const drySeconds = options.dryingTime ?? 60;
    const seepage = Math.max(options.seepage ?? 0.003, 1e-6);
    const steps = options.stepsPerWaterStep ?? 1;
    this.#params.set(0, {
      gridSize,
      worldSize: config.worldSize,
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
      erosionSpeed: ((options.erosionSpeed ?? 0.25) * timeStep * steps) / cellSize,
    });
    this.#uploadMaterials();
    this.#uploadGround();

    this.constantsWgsl = [
      `const PARTICLES_PER_CELL = ${PARTICLES_PER_CELL}.0;`,
      `const SHEAR_SHARE = ${SHEAR_SHARE};`,
      `const BLOCK_SIZE = ${BLOCK_SIZE}u;\n`,
      `const TOUCHED = 0x${TOUCHED.toString(16)}u;`,
      `const ENTERING = 0x${ENTERING.toString(16)}u;`,
      `const RESTLESS = 0x${RESTLESS.toString(16)}u;`,
      `const WINDOWED = ${config.isWindowed};`,
      `const LIVING = ${land !== undefined};`,
      `const BODY_GROUND = ${land ? 1 : 0}u;\n`,
    ].join('\n');
    this.#active =
      this.#sleeps && (options.activeLists ?? true)
        ? new ActiveWork(device, {
            params: this.paramsBuffer,
            particles: this.particleBuffer,
            blockStates: this.#blockStates,
            packed: this.packed,
            maxParticles,
            blocks,
            constants: this.constantsWgsl,
          })
        : null;
    this.land =
      land && shared
        ? new LivingLand(device, config, land, {
            params: this.paramsBuffer,
            particles: this.particleBuffer,
            materials: this.materialBuffer,
            colliders: this.colliderBuffer,
            restlessness: this.#restlessness,
            grid,
            waterGrid: shared.gridBuffer,
            ground: this.groundBuffer,
            packed: this.packed,
            capacity: maxParticles,
            constants: this.constantsWgsl,
            seabed: options.seabed ?? null,
          })
        : null;
    this.#footing = new Footing(device, config, {
      params: this.paramsBuffer,
      particles: this.particleBuffer,
      grid,
      ground: this.groundBuffer,
      materials: this.materialBuffer,
      bodies: bodyBuffer,
      attachments,
      colliders: this.colliderBuffer,
      packed: this.packed,
      constants: this.constantsWgsl,
    });
    if (land) this.#particleCount = maxParticles;
    const usesList = this.#active ? 1 : 0;
    const noList = this.#active ? null : createBuffer('no list', LISTING_BYTES, STORAGE);
    const activeBlocks = this.#active?.blockList ?? noList!;
    const activeParticles = this.#active?.particleList ?? noList!;
    const listing = this.#active?.listing ?? noList!;
    const base = [this.constantsWgsl, gridWgsl];
    const colliderModule = [colliderStructWgsl, colliderWgsl];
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
        [
          paramsBuffer,
          particleBuffer,
          accumulator,
          this.#blockStates,
          materialBuffer,
          activeParticles,
        ],
        { usesList, usesBox: this.#sortEvery > 0 ? 1 : 0 },
      ),
      updateGrid: createStage(
        device,
        'update grain grid',
        [
          ...base,
          ...colliderModule,
          attachmentWgsl,
          beltWgsl,
          accumulatorWgsl,
          reactionWgsl,
          updateGridWgsl,
        ],
        [
          paramsBuffer,
          accumulator,
          grid,
          colliderBuffer,
          reactions,
          this.#blockStates,
          groundBuffer,
          attachments,
          activeBlocks,
        ],
        { usesList },
      ),
      moveColliders: createStage(
        device,
        'move colliders',
        [
          ...base,
          ...colliderModule,
          storeColliderWgsl,
          reactionWgsl,
          takeReactionWgsl,
          moveCollidersWgsl,
        ],
        [paramsBuffer, colliderBuffer, reactions],
        { ownSlots },
      ),
      moveBodies: createStage(
        device,
        'move bodies',
        [
          ...base,
          ...colliderModule,
          attachmentWgsl,
          bodyWgsl,
          beltWgsl,
          reactionWgsl,
          takeReactionWgsl,
          materialWgsl,
          footingWgsl,
          moveBodiesWgsl,
          rollOnWheelsWgsl,
          standOnSoilWgsl,
        ],
        [
          paramsBuffer,
          colliderBuffer,
          reactions,
          attachments,
          bodyBuffer,
          this.land?.cover ?? groundBuffer,
          groundBuffer,
          this.#footing.buffer,
          this.#footing.contacts,
          materialBuffer,
        ],
      ),
      coupling: shared
        ? createCoupling(device, shared, steps, {
            base,
            params: paramsBuffer,
            grid,
            moisture,
            blockStates: this.#blockStates,
            restlessness: this.#restlessness,
            ground: groundBuffer,
            activeBlocks,
            roles: (this.#roles = createBuffer('roles', MAX_BORROWED * 4, STORAGE | COPY_DST)),
            colliders: colliderBuffer,
            bodies: bodyBuffer,
            turn: createBuffer('turn', 4, STORAGE),
            reactions,
            attachments,
            timeStep,
          })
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
          activeParticles,
        ],
        { usesList },
      ),
      disturbBlocks: createStage(
        device,
        'disturb blocks',
        [...base, ...colliderModule, attachmentWgsl, disturbBlocksWgsl],
        [paramsBuffer, this.#restlessness, colliderBuffer, attachments, grid],
      ),
      sleepBlocks: createStage(
        device,
        'sleep blocks',
        [...base, windowEdgeWgsl, listingWgsl, sleepBlocksWgsl],
        [paramsBuffer, this.#restlessness, this.#blockStates, listing],
      ),
      enterBlocks: createStage(
        device,
        'enter blocks',
        [...base, windowEdgeWgsl, enterBlocksWgsl],
        [paramsBuffer, this.#restlessness, grid, moisture],
      ),
    };
    this.#sorter =
      this.#sortEvery > 0
        ? new CellSorter(device, {
            params: paramsBuffer,
            particles: particleBuffer,
            packed: this.packed,
            blocks,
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

  /** Where the grid is in the tank: its lowest cell. */
  get origin(): Vec3 {
    return this.#origin;
  }

  /**
   * Moves the grid to another part of the tank before the next frame. Only for a window, and only by
   * whole blocks. What it leaves behind stays as it is.
   */
  moveWindow(origin: Vec3): void {
    if (origin.every((cell, axis) => cell === this.#origin[axis])) return;
    const previous = this.#hasMoved ? null : this.#origin;
    if (previous) this.#previousOrigin = previous;
    this.#origin = origin;
    this.#hasMoved = true;
    this.#params.set(0, {
      windowOrigin: origin,
      ...(previous && { previousOrigin: previous }),
    });
    this.#uploadGround(previous ?? undefined);
  }

  /** With `land`: the middle of the ground that is loose, and what machines carry. Call every frame. */
  setFocus(focus: readonly [x: number, z: number], held: readonly HeldBox[]): void {
    if (!this.land) return;
    this.land.update(focus, held);
    const moved = Math.hypot(focus[0] - this.#focus[0], focus[1] - this.#focus[1]);
    if (moved < BLOCK_SIZE * this.config.cellSize) return;
    this.#focus = focus;
    this.#surveyIsDue = true;
  }

  /** Cells from the corner that the colliders of the other solver count from to that of this tank. */
  setBorrowedShift(shift: Vec3): void {
    this.#params.set(0, { borrowedShift: shift });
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
    const format = particleFormat(this.packed);
    const at = format.offsets;
    const wordOf = (particle: number, word: number) => particleWord(format, count, particle, word);
    const floats = new Float32Array((count * particleBytes(this.packed)) / 4);
    const words = new Uint32Array(floats.buffer);
    const { offsets } = ParticleLayout;
    const woken = new Set<number>();
    for (let i = 0; i < count; i++) {
      let block = 0;
      let blockStride = 1;
      for (let axis = 0; axis < 3; axis++) {
        const cell = (positions[i * 3 + axis]! - tankOrigin[axis]!) / cellSize;
        floats[wordOf(i, axis)] = cell;
        floats[wordOf(i, at.velocity + axis)] = speed[axis]!;
        floats[wordOf(i, at.strain + axis)] = strain?.[i * 3 + axis] ?? 0;
        const blocks = this.#blockCount[axis]!;
        const last = Math.ceil(this.config.worldSize[axis]! / BLOCK_SIZE) - 1;
        // Where the window is elsewhere, this wakes something else, which does no harm.
        const place = Math.min(Math.max(Math.floor(cell / BLOCK_SIZE), 0), last) % blocks;
        block += blockStride * place;
        blockStride *= blocks;
      }
      if (woken.size <= MAX_WOKEN_BLOCKS) woken.add(block);
      floats[wordOf(i, at.wetness)] = typeof wetness === 'number' ? wetness : wetness[i]!;
      const kind =
        (typeof material === 'number' ? material : material[i]!) | (this.#nextRandom() << 4);
      if (this.packed) {
        words[wordOf(i, at.density)] = ONE_AS_HALF << 16;
        // Full bond in the upper half.
        words[wordOf(i, 3)] = kind | (0xffff << 16);
      } else {
        floats[wordOf(i, at.density)] = 1;
        floats[wordOf(i, offsets.bond / 4)] = 1;
        words[wordOf(i, offsets.kind / 4)] = kind;
      }
    }
    const { rows, rowWords } = format;
    for (let row = 0; row < rows; row++) {
      const start = particleWord(
        format,
        this.config.maxParticles,
        this.#particleCount,
        row * rowWords,
      );
      const first = row * count * rowWords;
      this.device.queue.writeBuffer(
        this.particleBuffer,
        start * 4,
        floats,
        first,
        count * rowWords,
      );
    }
    this.#particleCount += count;
    this.#listsAreOld = true;

    if (woken.size > MAX_WOKEN_BLOCKS) {
      this.wake();
      return;
    }
    const delay = new Uint32Array([this.#sleepDelay]);
    for (const block of woken) this.device.queue.writeBuffer(this.#restlessness, block * 4, delay);
  }

  /** Copies the place and the material of every grain from the GPU. */
  async readGrains(): Promise<{ positions: Float32Array; materials: Uint8Array }> {
    const { config, device, particleBuffer, packed } = this;
    const count = this.#particleCount;
    const format = particleFormat(packed);
    // The first row has both.
    const size = Math.max(count * format.rowWords * 4, 4);
    const copy = device.createBuffer({
      label: 'grain copy',
      size,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(particleBuffer, 0, copy, 0, size);
    device.queue.submit([encoder.finish()]);
    await copy.mapAsync(GPUMapMode.READ);
    const floats = new Float32Array(copy.getMappedRange());
    const words = new Uint32Array(floats.buffer);
    const positions = new Float32Array(count * 3);
    const materials = new Uint8Array(count);
    const kindAt = packed ? 3 : ParticleLayout.offsets.kind / 4;
    for (let i = 0; i < count; i++) {
      const start = i * format.rowWords;
      for (let axis = 0; axis < 3; axis++) {
        positions[i * 3 + axis] =
          floats[start + axis]! * config.cellSize + config.tankOrigin[axis]!;
      }
      materials[i] = words[start + kindAt]! & 15;
    }
    copy.destroy();
    return { positions, materials };
  }

  clear(): void {
    this.land?.reset();
    this.#footing.reset();
    this.#surveyIsDue = true;
    if (!this.land) this.#particleCount = 0;
    this.#random = 1;
    this.#listsAreOld = true;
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
    this.colliders.update(colliders, elapsed);
  }

  /** The colliders of the other solver, in the order of its slots. */
  borrowColliders(slots: readonly (BorrowedCollider | null)[]): void {
    const same =
      slots.length === this.#borrowed.length && slots.every((one, i) => one === this.#borrowed[i]);
    if (same || !this.#roles) return;
    this.#borrowed = slots;
    this.colliders.bodies.borrow(slots);
    const roles = slots.map((one) => {
      if (!one || one.waterOnly) return BORROWED_AS.nothing;
      return one.hollow ? SHAPE_IDS.container : BORROWED_AS.itself;
    });
    this.device.queue.writeBuffer(this.#roles, 0, new Uint32Array(roles));
    this.wake();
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
    for (let i = 0; i < substeps; i++) this.substep(pass);
    pass.end();
  }

  /** Uploads the settings and sorts the particles when it is time to. */
  beginFrame(encoder: GPUCommandEncoder, timings?: StageTimings): void {
    this.#params.set(0, {
      particleCount: this.#particleCount,
      ownColliders: lastInUse(this.colliders.slots),
      borrowedColliders: lastInUse(this.#borrowed),
    });
    const { land } = this;
    land?.prepare(this.#origin);
    if (this.#hasMoved && land && !land.isNew) {
      // First everything that leaves becomes a surface, while the grid still covers it.
      this.#params.set(0, { windowOrigin: this.#previousOrigin });
      this.device.queue.writeBuffer(this.paramsBuffer, 0, this.#params.data);
      this.#params.set(0, { windowOrigin: this.#origin });
      this.device.queue.writeBuffer(this.#nextParams, 0, this.#params.data);
      land.survey(encoder);
      encoder.copyBufferToBuffer(this.#nextParams, 0, this.paramsBuffer, 0, SimulationParams.size);
    } else {
      this.device.queue.writeBuffer(this.paramsBuffer, 0, this.#params.data);
    }
    if (this.#hasMoved) {
      const pass = encoder.beginComputePass({ label: 'enter blocks' });
      runWorkgroups(pass, this.#stages.enterBlocks, this.blockTotal);
      pass.end();
      this.#listsAreOld = true;
    }
    const sinceSurvey = (this.#substep - this.#surveyed) * this.config.timeStep;
    const isDue =
      this.#frame++ % this.#sortEvery === 0 ||
      this.#hasMoved ||
      (land !== null && (this.#surveyIsDue || sinceSurvey > SURVEY_SECONDS));
    this.#hasMoved = false;
    if (this.#sorter && this.#particleCount > 0 && isDue)
      this.#sort(encoder, this.#sorter, timings);
    if (this.colliders.bodies.active) this.#footing.record(encoder, this.#particleCount);
  }

  #sort(encoder: GPUCommandEncoder, sorter: CellSorter, timings?: StageTimings): void {
    const { land } = this;
    this.#surveyIsDue = false;
    this.#surveyed = this.#substep;
    land?.survey(encoder);
    sorter.record(encoder, this.#particleCount, timings?.pass('sort'));
    land?.seed(encoder);
    this.#listsAreOld = true;
  }

  /** `isLast` only matters with another solver, whose steps can take several of these. */
  substep(pass: GPUComputePassEncoder, isLast = true): void {
    const { coupling, ...stages } = this.#stages;
    if (coupling) runStage(pass, coupling.borrowColliders);
    const checksSleep = this.#substep++ % SUBSTEPS_PER_SLEEP_CHECK === 0 && this.#sleeps;
    if (checksSleep) {
      runStage(pass, stages.disturbBlocks, this.#restlessness.size / 4);
      runStage(pass, stages.sleepBlocks, this.#blockStates.size / 4);
    }
    // One workgroup for each block.
    const blocks = this.#blockStates.size / 4;
    if (this.#active) {
      if (this.#listsAreOld) this.#active.update(pass, 'always');
      else if (checksSleep) this.#active.update(pass, 'if changed');
      this.#listsAreOld = false;
      this.#active.runParticles(pass, stages.particlesToGrid);
      this.#active.runBlocks(pass, stages.updateGrid);
    } else {
      if (this.#particleCount > 0) runStage(pass, stages.particlesToGrid, this.#particleCount);
      runWorkgroups(pass, stages.updateGrid, blocks);
    }
    if (coupling) {
      if (isLast) runWorkgroups(pass, coupling.coupleAll, blocks);
      else if (this.#active) this.#active.runBlocks(pass, coupling.coupleAwake);
      else runWorkgroups(pass, coupling.coupleAwake, blocks);
      runStage(pass, coupling.returnReactions);
    }
    runStage(pass, stages.moveColliders);
    if (this.colliders.bodies.active) runWorkgroups(pass, stages.moveBodies, MAX_BODIES);
    if (this.#active) this.#active.runParticles(pass, stages.gridToParticles);
    else if (this.#particleCount > 0) runStage(pass, stages.gridToParticles, this.#particleCount);
  }

  destroy(): void {
    for (const buffer of this.#ownBuffers) buffer.destroy();
    this.#sorter?.destroy();
    this.#active?.destroy();
    this.#footing.destroy();
    this.land?.destroy();
    this.colliders.destroy();
  }

  #uploadMaterials(): void {
    const data = new StructArray(MaterialLayout, MAX_MATERIALS);
    this.materials.forEach((material, index) => {
      data.set(index, { ...toSolverMaterial(material, this.config) });
    });
    this.device.queue.writeBuffer(this.materialBuffer, 0, data.data);
  }

  /** `previous` is where the grid was before, when what it covered then is there already. */
  #uploadGround(previous?: Vec3): void {
    if (!this.#groundAt || this.land) return;
    const { gridSize, cellSize, tankOrigin } = this.config;
    const [originX, , originZ] = this.#origin;
    const isKnown = (cell: number, axis: 0 | 2) =>
      previous && cell >= previous[axis] && cell < previous[axis] + gridSize[axis];
    for (let z = originZ; z < originZ + gridSize[2]; z++) {
      for (let x = originX; x < originX + gridSize[0]; x++) {
        if (isKnown(x, 0) && isKnown(z, 2)) continue;
        const { height, material } = this.#groundAt(
          tankOrigin[0] + (x + 0.5) * cellSize,
          tankOrigin[2] + (z + 0.5) * cellSize,
        );
        const start = ((x % gridSize[0]) + gridSize[0] * (z % gridSize[2])) * 2;
        this.#ground[start] = height / cellSize;
        this.#ground[start + 1] = material;
      }
    }
    this.device.queue.writeBuffer(this.groundBuffer, 0, this.#ground);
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

/** Number of slots up to the last one that holds something. */
const lastInUse = (slots: readonly unknown[]): number =>
  slots.findLastIndex((slot) => slot !== null) + 1;

interface CouplingSources {
  readonly base: readonly string[];
  readonly params: GPUBuffer;
  readonly grid: GPUBuffer;
  readonly moisture: GPUBuffer;
  readonly blockStates: GPUBuffer;
  readonly restlessness: GPUBuffer;
  readonly ground: GPUBuffer;
  readonly activeBlocks: GPUBuffer;
  readonly roles: GPUBuffer;
  readonly colliders: GPUBuffer;
  readonly bodies: GPUBuffer;
  readonly turn: GPUBuffer;
  readonly reactions: GPUBuffer;
  readonly attachments: GPUBuffer;
  readonly timeStep: number;
}

/** The stages that tie this solver to the one of the water. */
function createCoupling(
  device: GPUDevice,
  shared: SharedSolver,
  steps: number,
  sources: CouplingSources,
) {
  const { base, params, grid, moisture, blockStates, restlessness, ground } = sources;
  const { activeBlocks, roles, colliders, bodies, turn, reactions, attachments, timeStep } =
    sources;
  const slotsWgsl = `const FIRST_BORROWED = ${FIRST_BORROWED}u;\n`;
  const couple = (isLast: number) =>
    createStage(
      device,
      'couple water',
      [...base, coupleWaterWgsl],
      [params, shared.gridBuffer, grid, moisture, blockStates, restlessness, ground, activeBlocks],
      { steps, isLast },
    );
  return {
    borrowColliders: createStage(
      device,
      'borrow colliders',
      [
        shared.colliderWgsl,
        grainColliderWgsl,
        bodyWgsl,
        slotsWgsl,
        `const ROLE_SAME = ${BORROWED_AS.itself}u;\n`,
        borrowCollidersWgsl,
      ],
      [shared.colliderBuffer, roles, colliders, bodies, turn, params],
      { steps },
    ),
    coupleAwake: couple(0),
    coupleAll: couple(1),
    returnReactions: createStage(
      device,
      'return reactions',
      [
        `const MAX_COLLIDERS = ${MAX_BORROWED};\n`,
        shared.reactionWgsl,
        slotsWgsl,
        `const GRAIN_REACTION_SCALE = ${REACTION_SCALE}.0;\n`,
        AttachmentLayout.wgsl,
        returnReactionsWgsl,
      ],
      [reactions, shared.reactionBuffer, attachments],
      { steps, loadShare: Math.min(timeStep / LOAD_SECONDS, 1) },
    ),
  };
}
