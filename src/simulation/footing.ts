import type { SimulationConfig } from './config';
import {
  attachmentWgsl,
  bodyWgsl,
  colliderStructWgsl,
  ContactLayout,
  MAX_BODIES,
  materialWgsl,
  particleWgsl,
} from './layouts';
import colliderWgsl from './shaders/collider.wgsl?raw';
import findSoilWgsl from './shaders/find-soil.wgsl?raw';
import structWgsl from './shaders/footing.wgsl?raw';
import gridWgsl from './shaders/grid.wgsl?raw';
import surveyFootingWgsl from './shaders/survey-footing.wgsl?raw';
import { createStage, runStage, type Stage } from './stage';

const FOOTING_BYTES = 16;
/** Places where one machine can touch the soil at once. */
const MAX_CONTACTS = 96;
/** Wheels on springs of one machine. More than that would have no contacts left. */
const MAX_WHEELS = 12;

/** For the shader that moves the machines. */
export const footingWgsl = `${structWgsl}${ContactLayout.wgsl}const MAX_CONTACTS = ${MAX_CONTACTS}u;\nconst MAX_WHEELS = ${MAX_WHEELS}u;\n`;

export interface FootingSources {
  readonly params: GPUBuffer;
  readonly particles: GPUBuffer;
  readonly grid: GPUBuffer;
  readonly ground: GPUBuffer;
  readonly materials: GPUBuffer;
  readonly bodies: GPUBuffer;
  readonly attachments: GPUBuffer;
  readonly colliders: GPUBuffer;
  readonly packed: boolean;
  /** WGSL constants for grid.wgsl. */
  readonly constants: string;
}

/** Keeps track of the soil that wheels and tracks stand on. See docs/architecture.md. */
export class Footing {
  /** `Footing` for each column of cells. */
  readonly buffer: GPUBuffer;
  /** What every contact gave in the last substep. */
  readonly contacts: GPUBuffer;
  readonly #tops: GPUBuffer;
  readonly #columns: number;
  readonly #findSoil: Stage;
  readonly #survey: Stage;
  #isReset = false;

  constructor(device: GPUDevice, { gridSize }: SimulationConfig, sources: FootingSources) {
    const { params, particles, bodies, constants, packed } = sources;
    this.#columns = gridSize[0] * gridSize[2];
    const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
    const createBuffer = (label: string, size: number) =>
      device.createBuffer({ label, size, usage });
    this.buffer = createBuffer('footings', this.#columns * FOOTING_BYTES);
    this.contacts = createBuffer('soil contacts', MAX_BODIES * MAX_CONTACTS * ContactLayout.size);
    this.#tops = createBuffer('soil tops', this.#columns * 4);
    const base = [constants, gridWgsl, bodyWgsl, structWgsl];
    this.#findSoil = createStage(
      device,
      'find soil',
      [...base, particleWgsl(packed), findSoilWgsl],
      [params, particles, bodies, this.#tops],
    );
    this.#survey = createStage(
      device,
      'survey footing',
      [...base, materialWgsl, attachmentWgsl, colliderStructWgsl, colliderWgsl, surveyFootingWgsl],
      [
        params,
        sources.grid,
        sources.ground,
        sources.materials,
        bodies,
        sources.attachments,
        sources.colliders,
        this.#tops,
        this.buffer,
      ],
    );
  }

  /** Call once per frame, before its substeps. */
  record(encoder: GPUCommandEncoder, particleCount: number): void {
    if (this.#isReset) {
      encoder.clearBuffer(this.buffer);
      encoder.clearBuffer(this.contacts);
      this.#isReset = false;
    }
    encoder.clearBuffer(this.#tops);
    const pass = encoder.beginComputePass({ label: 'footing' });
    runStage(pass, this.#findSoil, particleCount);
    runStage(pass, this.#survey, this.#columns);
    pass.end();
  }

  /** Forgets everything, for a restart. */
  reset(): void {
    this.#isReset = true;
  }

  destroy(): void {
    for (const buffer of [this.buffer, this.contacts, this.#tops]) buffer.destroy();
  }
}
