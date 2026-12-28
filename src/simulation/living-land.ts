import { StructArray } from '../gpu/struct';
import type { Vec3 } from '../math/vec3';
import { PARTICLES_PER_CELL, type SimulationConfig } from './config';
import {
  BLOCK_SIZE,
  colliderStructWgsl,
  HoldLayout,
  holdsWgsl,
  LandLayout,
  MAX_HOLDS,
  materialWgsl,
  particleWgsl,
} from './layouts';
import colliderWgsl from './shaders/collider.wgsl?raw';
import drawSeabedWgsl from './shaders/draw-seabed.wgsl?raw';
import gridWgsl from './shaders/grid.wgsl?raw';
import holdsCodeWgsl from './shaders/holds.wgsl?raw';
import landWgsl from './shaders/land.wgsl?raw';
import landIndexWgsl from './shaders/land-index.wgsl?raw';
import measureLandWgsl from './shaders/measure-land.wgsl?raw';
import removeGrainsWgsl from './shaders/remove-grains.wgsl?raw';
import seedGrainsWgsl from './shaders/seed-grains.wgsl?raw';
import settleLandWgsl from './shaders/settle-land.wgsl?raw';
import surveyLandWgsl from './shaders/survey-land.wgsl?raw';
import touchLandWgsl from './shaders/touch-land.wgsl?raw';
import weighLandWgsl from './shaders/weigh-land.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

/** The ground at one place, with materials as indices. Heights are in metres. */
export interface LandPoint {
  /** Of the surface. */
  readonly height: number;
  /** Of the bedrock, which nothing digs into. */
  readonly bed: number;
  readonly material: number;
  /** What the surface looks like until somebody disturbs it. */
  readonly cover: number;
  /** Metres to the nearest pavement, negative on it. */
  readonly pavement: number;
  /** Share of the swell that gets here, 0 to 1. */
  readonly exposure: number;
  /** Below the level of the sea, but not a part of it. */
  readonly isDry: boolean;
}

export interface LandOptions {
  readonly pointAt: (x: number, z: number) => LandPoint;
  /** Metres between the places where `pointAt` is asked. */
  readonly resolution: number;
  /** Metres from the focus to each side in which the ground is loose. */
  readonly reach: number;
  /** Metres along the edge of it where the surface gives way to the grains bit by bit. */
  readonly blend: number;
  /** Deepest loose ground in metres. */
  readonly depth: number;
  /** Metres that machines sink into loose ground at most. */
  readonly give: number;
  /** Metres. */
  readonly seaLevel: number;
  /** Index of the material of roads. */
  readonly pavement: number;
  /** Metres that the line along the edge of roads is wide, or 0 for none. */
  readonly edgeLine: number;
  /** Wetness of each material at the start. */
  readonly wetness: readonly number[];
}

/** A box in the frame of a solid, in metres. */
export interface HeldBox {
  /** Slot of the solid. */
  readonly collider: number;
  readonly min: Vec3;
  readonly max: Vec3;
}

/** A picture of the seabed that the water reads, and that follows the ground here. */
export interface SeabedPicture {
  /** Metres above the floor in red and share of the swell in green. `rg32float`. */
  readonly texture: GPUTexture;
  /** World position of the corner of the first pixel. */
  readonly corner: readonly [x: number, z: number];
  /** Metres that a pixel covers. */
  readonly pixel: number;
  /** To be called when the picture has changed. */
  readonly changed: () => void;
}

export interface LandSources {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly materials: GPUBuffer;
  readonly colliders: GPUBuffer;
  readonly restlessness: GPUBuffer;
  readonly grid: GPUBuffer;
  readonly waterGrid: GPUBuffer;
  readonly ground: GPUBuffer;
  readonly packed: boolean;
  readonly capacity: number;
  /** WGSL constants for grid.wgsl. */
  readonly constants: string;
  readonly seabed: SeabedPicture | null;
}

const COLUMN_BYTES = 12;
const SURVEY_WORDS = 4;
const SUM_BYTES = 40;
/** Blocks that ground stays loose for beyond the distance at which it comes loose. */
const LINGER = 3;

/**
 * Particles that the loose part of the ground needs, with room for what gets heaped up on it and for what
 * machines carry.
 */
export function grainCapacity(options: LandOptions, cellSize: number): number {
  const side = (2 * options.reach) / cellSize + 2 * (LINGER + 1) * BLOCK_SIZE;
  return Math.ceil(side ** 2 * (options.depth / cellSize + 1) * PARTICLES_PER_CELL * 1.1);
}

/**
 * Ground that can be dug everywhere, in a world far too large to be made of grains.
 *
 * It keeps the height and the material of every column of cells. Around the focus, the ground is turned
 * into grains, and back into a surface once the focus is elsewhere. All of it happens on the GPU. See
 * docs/architecture.md.
 */
export class LivingLand {
  /** `LandColumn` for every column of the world. */
  readonly columns: GPUBuffer;
  /** Height of the surface, or -1 where grains are drawn, and of what machines stand on. For the window. */
  readonly cover: GPUBuffer;
  readonly settings: GPUBuffer;
  readonly #values = new StructArray(LandLayout);
  readonly #holds = new StructArray(HoldLayout, MAX_HOLDS);
  readonly #holdBuffer: GPUBuffer;
  readonly #survey: GPUBuffer;
  readonly #sums: GPUBuffer;
  readonly #count: GPUBuffer;
  readonly #measured: GPUBuffer;
  readonly #stages: Readonly<
    Record<'start' | 'touch' | 'weigh' | 'measure' | 'settle' | 'remove' | 'seed', Stage>
  >;
  readonly #drawSeabed: Stage | null;
  #seabedSize: readonly [number, number] = [0, 0];
  #isNew = true;
  /** For reading how many grains there are, without waiting for it. */
  readonly #tally: GPUBuffer;
  #tallyState: 'free' | 'copied' | 'reading' = 'free';
  #grainCount = 0;

  constructor(
    readonly device: GPUDevice,
    readonly config: SimulationConfig,
    readonly options: LandOptions,
    readonly sources: LandSources,
  ) {
    const { worldSize, gridSize, cellSize } = config;
    const { params, particles, colliders, seabed, constants, packed } = sources;
    const { STORAGE, UNIFORM, COPY_DST, COPY_SRC } = GPUBufferUsage;
    const createBuffer = (label: string, size: number, usage: GPUBufferUsageFlags) =>
      device.createBuffer({ label, size, usage });
    const columnCount = gridSize[0] * gridSize[2];
    this.columns = createBuffer(
      'land',
      worldSize[0] * worldSize[2] * COLUMN_BYTES,
      STORAGE | COPY_SRC,
    );
    this.cover = createBuffer('cover', columnCount * 8, STORAGE | COPY_SRC);
    this.settings = createBuffer('land settings', LandLayout.size, UNIFORM | COPY_DST);
    this.#holdBuffer = createBuffer('holds', this.#holds.data.byteLength, UNIFORM | COPY_DST);
    this.#sums = createBuffer('land sums', columnCount * SUM_BYTES, STORAGE | COPY_DST);
    this.#count = createBuffer('grain count', 4, STORAGE | COPY_DST | COPY_SRC);
    this.#tally = createBuffer('grain tally', 4, GPUBufferUsage.MAP_READ | COPY_DST);
    this.#measured = createBuffer('measured land', columnCount * 8, STORAGE);
    this.#survey = this.#surveyWorld();

    const wetness = [...options.wetness, ...Array<number>(8).fill(0)];
    this.#values.set(0, {
      reach: options.reach / cellSize,
      release: options.reach / cellSize + LINGER * BLOCK_SIZE,
      blend: options.blend / cellSize,
      seaLevel: options.seaLevel / cellSize,
      give: options.give / cellSize,
      capacity: sources.capacity,
      pavement: options.pavement,
      edgeLine: options.edgeLine,
      wetnessLow: wetness.slice(0, 4),
      wetnessHigh: wetness.slice(4, 8),
    });

    const { settings, columns, cover } = this;
    const [sums, count, measured, holds] = [
      this.#sums,
      this.#count,
      this.#measured,
      this.#holdBuffer,
    ];
    const base = [constants, gridWgsl, LandLayout.wgsl, landWgsl, landIndexWgsl];
    const solids = [colliderStructWgsl, colliderWgsl, holdsWgsl, holdsCodeWgsl];
    const create = (
      label: string,
      modules: readonly string[],
      resources: readonly (GPUBuffer | GPUTextureView)[],
    ) => createStage(device, label, [...base, ...modules], resources);
    this.#stages = {
      start: create('survey land', [surveyLandWgsl], [params, settings, this.#survey, columns]),
      touch: create(
        'touch land',
        [colliderStructWgsl, colliderWgsl, touchLandWgsl],
        [params, sources.restlessness, columns, colliders],
      ),
      weigh: create(
        'weigh land',
        [particleWgsl(packed), ...solids, weighLandWgsl],
        [params, settings, holds, particles, columns, colliders, sums],
      ),
      measure: create('measure land', [measureLandWgsl], [params, columns, sums, measured]),
      settle: create(
        'settle land',
        [settleLandWgsl],
        [
          params,
          settings,
          sums,
          measured,
          columns,
          sources.ground,
          cover,
          sources.grid,
          sources.waterGrid,
          sources.restlessness,
        ],
      ),
      remove: create(
        'remove grains',
        [particleWgsl(packed, true), ...solids, removeGrainsWgsl],
        [params, settings, holds, particles, columns, colliders, count],
      ),
      seed: create(
        'seed grains',
        [particleWgsl(packed, true), materialWgsl, seedGrainsWgsl],
        [params, settings, sources.materials, particles, columns, count],
      ),
    };
    this.#drawSeabed = seabed
      ? create(
          'draw seabed',
          [drawSeabedWgsl],
          [params, settings, columns, seabed.texture.createView()],
        )
      : null;
  }

  /** Before the first survey of all. */
  get isNew(): boolean {
    return this.#isNew;
  }

  /** Grains that the ground is made of right now, from a moment ago. */
  get grainCount(): number {
    return this.#grainCount;
  }

  /** How many particles are in use, as a u32. */
  get countBuffer(): GPUBuffer {
    return this.#count;
  }

  /** Call every frame before `survey`. `focus` is in metres. */
  update(focus: readonly [x: number, z: number], held: readonly HeldBox[]): void {
    if (this.#tallyState === 'copied') void this.#readTally();
    const { cellSize, tankOrigin } = this.config;
    held.slice(0, MAX_HOLDS).forEach(({ collider, min, max }, index) => {
      const inCells = (corner: Vec3) => corner.map((value) => value / cellSize);
      this.#holds.set(index, { collider, low: inCells(min), high: inCells(max) });
    });
    this.device.queue.writeBuffer(this.#holdBuffer, 0, this.#holds.data);
    this.#values.set(0, {
      focus: [(focus[0] - tankOrigin[0]) / cellSize, (focus[1] - tankOrigin[2]) / cellSize],
      holdCount: Math.min(held.length, MAX_HOLDS),
    });
    // The surface is drawn around it in every frame.
    this.device.queue.writeBuffer(this.settings, 0, this.#values.data);
  }

  /** Where the window will be after the next survey. Call before it, and after `update`. */
  prepare(nextOrigin: Vec3): void {
    const { cellSize, tankOrigin, gridSize } = this.config;
    const { seabed } = this.sources;
    this.#values.set(0, { nextOrigin });
    if (seabed) {
      const { corner, pixel, texture } = seabed;
      const shift = [corner[0] - tankOrigin[0], corner[1] - tankOrigin[2]] as const;
      const range = (axis: 0 | 1, count: number) => {
        const cells = [nextOrigin[axis * 2]!, nextOrigin[axis * 2]! + gridSize[axis * 2]!] as const;
        const at = (cell: number) => (cell * cellSize - shift[axis]) / pixel;
        const first = Math.min(Math.max(Math.floor(at(cells[0])), 0), count);
        return [first, Math.min(Math.max(Math.ceil(at(cells[1])), first), count) - first] as const;
      };
      const [x, z] = [range(0, texture.width), range(1, texture.height)];
      this.#seabedSize = [x[1], z[1]];
      this.#values.set(0, {
        seabedCorner: [shift[0] / cellSize, shift[1] / cellSize],
        seabedPixel: pixel / cellSize,
        seabedFirst: [x[0], z[0]],
        seabedSize: this.#seabedSize,
      });
    }
    this.device.queue.writeBuffer(this.settings, 0, this.#values.data);
  }

  /**
   * Writes down what the grains look like now, and removes those of ground that is firm from now on. The
   * particles have to be sorted between this and `seed`.
   */
  survey(encoder: GPUCommandEncoder): void {
    const { worldSize, gridSize, isWindowed } = this.config;
    encoder.clearBuffer(this.#sums);
    encoder.clearBuffer(this.#count);
    if (this.#isNew) encoder.clearBuffer(this.sources.particles);
    const columns = gridSize[0] * gridSize[2];
    const pass = encoder.beginComputePass({ label: 'survey' });
    if (this.#isNew) {
      pass.setPipeline(this.#stages.start.pipeline.handle);
      pass.setBindGroup(0, this.#stages.start.bindings.handle);
      pass.dispatchWorkgroups(Math.ceil(worldSize[0] / 8), Math.ceil(worldSize[2] / 8));
      this.#isNew = false;
    }
    runStage(pass, this.#stages.touch, columns / BLOCK_SIZE ** 2);
    runStage(pass, this.#stages.weigh, this.sources.capacity);
    runStage(pass, this.#stages.measure, columns);
    runStage(pass, this.#stages.settle, columns);
    runStage(pass, this.#stages.remove, this.sources.capacity);
    if (this.#drawSeabed && isWindowed && this.#seabedSize[0] * this.#seabedSize[1] > 0) {
      pass.setPipeline(this.#drawSeabed.pipeline.handle);
      pass.setBindGroup(0, this.#drawSeabed.bindings.handle);
      pass.dispatchWorkgroups(
        ...(this.#seabedSize.map((n) => Math.ceil(n / 8)) as [number, number]),
      );
      this.sources.seabed!.changed();
    }
    pass.end();
  }

  /** Fills the ground that has come loose. */
  seed(encoder: GPUCommandEncoder): void {
    const pass = encoder.beginComputePass({ label: 'seed grains' });
    runStage(pass, this.#stages.seed, this.config.gridSize[0] * this.config.gridSize[2]);
    pass.end();
    if (this.#tallyState === 'free') {
      encoder.copyBufferToBuffer(this.#count, 0, this.#tally, 0, 4);
      this.#tallyState = 'copied';
    }
  }

  /** Back to how the world was at the start. */
  reset(): void {
    this.#isNew = true;
  }

  destroy(): void {
    for (const buffer of [
      this.columns,
      this.cover,
      this.settings,
      this.#holdBuffer,
      this.#survey,
      this.#sums,
      this.#count,
      this.#measured,
      this.#tally,
    ]) {
      buffer.destroy();
    }
  }

  async #readTally(): Promise<void> {
    this.#tallyState = 'reading';
    try {
      await this.#tally.mapAsync(GPUMapMode.READ);
    } catch {
      // Destroyed in the meantime.
      return;
    }
    const [count = 0] = new Uint32Array(this.#tally.getMappedRange());
    this.#grainCount = Math.min(count, this.sources.capacity);
    this.#tally.unmap();
    this.#tallyState = 'free';
  }

  /** Asks for the ground at regular distances. The GPU fills in what is between. */
  #surveyWorld(): GPUBuffer {
    const { worldSize, tankOrigin, cellSize } = this.config;
    const { resolution, pointAt } = this.options;
    const [columns, rows] = [0, 2].map(
      (axis) => Math.ceil((worldSize[axis]! * cellSize) / resolution) + 1,
    ) as [number, number];
    const floats = new Float32Array(columns * rows * SURVEY_WORDS);
    const words = new Uint32Array(floats.buffer);
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const point = pointAt(
          tankOrigin[0] + column * resolution,
          tankOrigin[2] + row * resolution,
        );
        const start = (row * columns + column) * SURVEY_WORDS;
        floats[start] = point.height / cellSize;
        floats[start + 1] = point.bed / cellSize;
        floats[start + 2] = point.pavement;
        words[start + 3] =
          point.material |
          (point.cover << 4) |
          (Math.round(point.exposure * 255) << 8) |
          ((point.isDry ? 1 : 0) << 16);
      }
    }
    this.#values.set(0, {
      surveyCorner: [0, 0],
      surveyPixel: resolution / cellSize,
      surveySize: [columns, rows],
    });
    const buffer = this.device.createBuffer({
      label: 'land survey',
      size: floats.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    this.device.queue.writeBuffer(buffer, 0, floats);
    return buffer;
  }
}
