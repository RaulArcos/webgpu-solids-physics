import { particleWgsl } from './layouts';
import gridWgsl from './shaders/grid.wgsl?raw';
import listBlocksWgsl from './shaders/list-blocks.wgsl?raw';
import listParticlesWgsl from './shaders/list-particles.wgsl?raw';
import sizeWorkWgsl from './shaders/size-work.wgsl?raw';
import { createStage, runIndirect, runStage, type Stage } from './stage';

/** Where the arguments of each indirect dispatch start in `work`. */
const BLOCK_GROUPS = 0;
const PARTICLE_GROUPS = 16;
const WORK_BYTES = 32;
export const LISTING_BYTES = 32;

const activeWorkWgsl = `struct ActiveWork {
  blockGroups: vec3u,
  blocks: atomic<u32>,
  particleGroups: vec3u,
  particles: atomic<u32>,
}
`;

/** The work of making the lists. Separate, since a buffer cannot size a dispatch that writes to it. */
export const listingWgsl = `struct Listing {
  blockGroups: vec3u,
  // 1 when a block fell asleep or woke up.
  changed: atomic<u32>,
  particleGroups: vec3u,
}
`;

export interface ActiveWorkSources {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly blockStates: GPUBuffer;
  readonly packed: boolean;
  readonly maxParticles: number;
  readonly blocks: number;
  /** WGSL constants for grid.wgsl. */
  readonly constants: string;
}

/**
 * Keeps lists of the grid blocks and particles that are not asleep, so the solver does not even
 * have to look at the others.
 */
export class ActiveWork {
  /** Blocks of the grid. */
  readonly blockList: GPUBuffer;
  /** Groups of 64 particles that are next to each other in memory. */
  readonly particleList: GPUBuffer;
  /** Arguments for the dispatches, and the length of each list. */
  readonly #work: GPUBuffer;
  readonly listing: GPUBuffer;
  readonly #start: Readonly<Record<'always' | 'if changed', Stage>>;
  readonly #listBlocks: Stage;
  readonly #listParticles: Stage;
  readonly #finish: Stage;

  constructor(device: GPUDevice, sources: ActiveWorkSources) {
    const { params, particles, blockStates, packed, maxParticles, blocks, constants } = sources;
    const { STORAGE, INDIRECT } = GPUBufferUsage;
    const createBuffer = (label: string, size: number, usage: GPUBufferUsageFlags) =>
      device.createBuffer({ label, size, usage });
    this.blockList = createBuffer('active blocks', blocks * 4, STORAGE);
    this.particleList = createBuffer('active particles', Math.ceil(maxParticles / 64) * 4, STORAGE);
    this.#work = createBuffer('active work', WORK_BYTES, STORAGE | INDIRECT);
    this.listing = createBuffer('listing', LISTING_BYTES, STORAGE | INDIRECT);

    const sizeWork = (isStart: number, isForced: number) =>
      createStage(
        device,
        'size work',
        [activeWorkWgsl, listingWgsl, sizeWorkWgsl],
        [params, this.#work, this.listing],
        { isStart, isForced },
      );
    this.#start = { always: sizeWork(1, 1), 'if changed': sizeWork(1, 0) };
    this.#finish = sizeWork(0, 0);
    this.#listBlocks = createStage(
      device,
      'list blocks',
      [constants, gridWgsl, activeWorkWgsl, listBlocksWgsl],
      [params, blockStates, this.blockList, this.#work],
    );
    this.#listParticles = createStage(
      device,
      'list particles',
      [constants, gridWgsl, particleWgsl(packed), activeWorkWgsl, listParticlesWgsl],
      [params, particles, blockStates, this.particleList, this.#work],
    );
  }

  /**
   * Makes new lists. Use `always` when particles were added or changed places in memory, and
   * `if changed` after a check of which blocks sleep.
   */
  update(pass: GPUComputePassEncoder, when: 'always' | 'if changed'): void {
    runStage(pass, this.#start[when]);
    runIndirect(pass, this.#listBlocks, this.listing, BLOCK_GROUPS);
    runIndirect(pass, this.#listParticles, this.listing, PARTICLE_GROUPS);
    runStage(pass, this.#finish);
  }

  runBlocks(pass: GPUComputePassEncoder, stage: Stage): void {
    runIndirect(pass, stage, this.#work, BLOCK_GROUPS);
  }

  runParticles(pass: GPUComputePassEncoder, stage: Stage): void {
    runIndirect(pass, stage, this.#work, PARTICLE_GROUPS);
  }

  destroy(): void {
    for (const buffer of [this.blockList, this.particleList, this.#work, this.listing])
      buffer.destroy();
  }
}
