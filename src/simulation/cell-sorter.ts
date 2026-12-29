import { BLOCK_SIZE, particleFormat, particleWgsl, type ParticleFormat } from './layouts';
import countParticlesWgsl from './shaders/count-particles.wgsl?raw';
import gridWgsl from './shaders/grid.wgsl?raw';
import placeParticlesWgsl from './shaders/place-particles.wgsl?raw';
import spreadSumsWgsl from './shaders/spread-sums.wgsl?raw';
import sumBlocksWgsl from './shaders/sum-blocks.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

/** Numbers that one invocation adds up. Matches `RUN` in the shaders. */
const RUN = 64;

export interface SorterSources {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly packed: boolean;
  /** Blocks of the grid. */
  readonly blocks: number;
  /** WGSL constants for grid.wgsl. */
  readonly constants: string;
}

/**
 * Counting sort of the particles by grid cell, one block after another. Neighbours in the pile then sit together in memory,
 * which speeds up everything that goes through the grid.
 */
export class CellSorter {
  readonly #particles: GPUBuffer;
  readonly #sorted: GPUBuffer;
  /** Level 0 has a number per cell, and each next level one per run of the level before. */
  readonly #levels: GPUBuffer[] = [];
  readonly #count: Stage;
  readonly #sums: { stage: Stage; items: number }[] = [];
  readonly #spreads: { stage: Stage; items: number }[] = [];
  readonly #place: Stage;
  readonly #format: ParticleFormat;

  constructor(device: GPUDevice, sources: SorterSources) {
    const { params, particles, packed, blocks, constants } = sources;
    this.#particles = particles;
    this.#format = particleFormat(packed);
    const { STORAGE, COPY_SRC, COPY_DST } = GPUBufferUsage;
    this.#sorted = device.createBuffer({
      label: 'sorted particles',
      size: particles.size,
      usage: STORAGE | COPY_SRC,
    });

    // One more each for what the grid does not cover and for places that are not in use.
    const lengths = [blocks * BLOCK_SIZE ** 3 + 2];
    while (lengths.at(-1)! > 1) lengths.push(Math.ceil(lengths.at(-1)! / RUN));
    for (const length of lengths) {
      this.#levels.push(
        device.createBuffer({
          label: 'cell sums',
          size: Math.max(length * 4, 16),
          usage: STORAGE | COPY_DST,
        }),
      );
    }

    this.#count = createStage(
      device,
      'count particles',
      [constants, particleWgsl(packed), gridWgsl, countParticlesWgsl],
      [params, particles, this.#levels[0]!],
    );
    for (let level = 0; level + 1 < lengths.length; level++) {
      const pair = [this.#levels[level]!, this.#levels[level + 1]!];
      this.#sums.push({
        stage: createStage(device, 'sum cells', [sumBlocksWgsl], pair),
        items: lengths[level + 1]!,
      });
      // The last level holds only the grand total.
      if (level + 2 < lengths.length) {
        this.#spreads.unshift({
          stage: createStage(device, 'spread sums', [spreadSumsWgsl], pair),
          items: lengths[level]!,
        });
      }
    }
    this.#place = createStage(
      device,
      'place particles',
      [
        constants,
        `const ROWS = ${this.#format.rows}u;\nconst ROW_WORDS = ${this.#format.rowWords}u;\n`,
        gridWgsl,
        placeParticlesWgsl,
      ],
      [params, particles, this.#levels[0]!, this.#sorted],
    );
  }

  record(encoder: GPUCommandEncoder, particleCount: number, timing?: GPUComputePassDescriptor) {
    for (const level of this.#levels) encoder.clearBuffer(level);
    const pass = encoder.beginComputePass({ label: 'sort particles', ...timing });
    runStage(pass, this.#count, particleCount);
    for (const { stage, items } of this.#sums) runStage(pass, stage, items);
    for (const { stage, items } of this.#spreads) runStage(pass, stage, items);
    runStage(pass, this.#place, particleCount);
    pass.end();
    const { rows, rowWords } = this.#format;
    for (let row = 0; row < rows; row++) {
      const start = (row * this.#particles.size) / rows;
      const size = particleCount * rowWords * 4;
      encoder.copyBufferToBuffer(this.#sorted, start, this.#particles, start, size);
    }
  }

  destroy(): void {
    this.#sorted.destroy();
    for (const level of this.#levels) level.destroy();
  }
}
