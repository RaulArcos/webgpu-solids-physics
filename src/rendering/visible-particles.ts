import type { StageTimings } from '../gpu/timings';
import type { GranularSimulation } from '../simulation/granular-simulation';
import { BLOCK_SIZE, particleWgsl } from '../simulation/layouts';
import countParticlesWgsl from '../simulation/shaders/count-particles.wgsl?raw';
import gridWgsl from '../simulation/shaders/grid.wgsl?raw';
import { createStage, runStage, type Stage } from '../simulation/stage';
import { FrameLayout } from './layouts';
import selectVisibleWgsl from './shaders/select-visible.wgsl?raw';

/** Works out each frame which particles can be seen, so the rest is never drawn. */
export class VisibleParticles {
  /** Indices of the particles to draw. */
  readonly list: GPUBuffer;
  /** Arguments for `drawIndirect`: 4 vertices for each particle in the list. */
  readonly draw: GPUBuffer;
  readonly #simulation: GranularSimulation;
  readonly #counts: GPUBuffer;
  readonly #count: Stage;
  readonly #select: Stage;

  constructor(simulation: GranularSimulation, frameBuffer: GPUBuffer, hidesBuried: boolean) {
    const { device, config, paramsBuffer, particleBuffer, groundBuffer, packed } = simulation;
    this.#simulation = simulation;
    const { STORAGE, COPY_DST, COPY_SRC, INDIRECT } = GPUBufferUsage;
    const createBuffer = (label: string, size: number, usage: GPUBufferUsageFlags) =>
      device.createBuffer({ label, size, usage });
    this.list = createBuffer('visible particles', config.maxParticles * 4, STORAGE);
    this.draw = createBuffer('particle draw', 16, STORAGE | INDIRECT | COPY_DST | COPY_SRC);
    this.#counts = createBuffer(
      'cell counts',
      (simulation.blockTotal * BLOCK_SIZE ** 3 + 2) * 4,
      STORAGE | COPY_DST,
    );

    const base = [simulation.constantsWgsl, particleWgsl(packed), gridWgsl];
    this.#count = createStage(
      device,
      'count visible',
      [...base, countParticlesWgsl],
      [paramsBuffer, particleBuffer, this.#counts],
    );
    this.#select = createStage(
      device,
      'select visible',
      [...base, FrameLayout.wgsl, selectVisibleWgsl],
      [
        paramsBuffer,
        particleBuffer,
        this.#counts,
        groundBuffer,
        this.list,
        this.draw,
        frameBuffer,
        simulation.land?.cover ?? groundBuffer,
      ],
      { hidesBuried: hidesBuried ? 1 : 0 },
    );
  }

  record(encoder: GPUCommandEncoder, timings?: StageTimings): void {
    const { device, particleCount } = this.#simulation;
    device.queue.writeBuffer(this.draw, 0, new Uint32Array([4, 0, 0, 0]));
    if (particleCount === 0) return;
    encoder.clearBuffer(this.#counts);
    const pass = encoder.beginComputePass({ label: 'visible particles', ...timings?.pass('cull') });
    runStage(pass, this.#count, particleCount);
    runStage(pass, this.#select, particleCount);
    pass.end();
  }

  destroy(): void {
    this.list.destroy();
    this.draw.destroy();
    this.#counts.destroy();
  }
}
