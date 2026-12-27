/**
 * Puts sand, dirt and other loose material into the tank of webgpu-water-physics.
 *
 * Nothing here imports that package. The types below describe what it hands to its extensions, so
 * both libraries stay independent.
 */
import { SolidsError } from './errors';
import type { Vec3 } from './math/vec3';
import { resolvePerformance, type PerformanceOptions, type PerformancePreset } from './performance';
import { Pile, type PileOptions, type SolidsEmitter } from './pile';
import { resolveAppearance, type AppearanceOptions } from './rendering/appearance';
import type { CameraFrame } from './rendering/orbit-camera';
import { SolidsRenderer } from './rendering/solids-renderer';
import { completeConfig, type SharedGrid } from './simulation/config';
import { EmitterFlow } from './simulation/emitter';
import type { GranularSimulation, SharedSolver, Stir } from './simulation/granular-simulation';
import { isFilled } from './simulation/seeding';

/** The part of `WaterHost` that is used here. */
export interface SolidsHost extends SharedGrid, SharedSolver {
  readonly device: GPUDevice;
  /** m/s² */
  readonly gravity: Vec3;
}

export interface SolidsLayerFrame {
  readonly substeps: number;
  readonly gravity: Vec3;
  readonly stir: Stir | null;
  /** Only compared with those of the last frame, so any kind will do. */
  readonly colliders: readonly unknown[];
}

/**
 * Options that the water decides are missing here: tank, detail, gravity, colliders and camera. The
 * material uses the grid of the water, so its number of particles follows from that.
 */
export interface SolidsLayerOptions extends PileOptions {
  appearance?: Pick<AppearanceOptions, 'grain'>;
  /**
   * The same as in `createSolids`, except for what belongs to the water: `stepMargin` only sets how
   * stiff the material is, and `stepHeight`, `autoResolution` and `timings` do nothing.
   */
  performance?: PerformancePreset | PerformanceOptions;
  /** How fast water sinks into the material, in m/s. Coarse sand is about 0.003 and gravel 0.03. */
  seepage?: number;
  /** Speed of the water that starts to carry resting grains away, in m/s. */
  erosionSpeed?: number;
}

/** Creates material for the `extensions` option of `createWater`. */
export function createSolidsLayer(options: SolidsLayerOptions = {}): SolidsLayer {
  return new SolidsLayer(options);
}

interface Running {
  readonly pile: Pile;
  readonly simulation: GranularSimulation;
  readonly renderer: SolidsRenderer;
}

/** Loose material in a tank of water. Can be used by one simulation at a time. */
export class SolidsLayer {
  /** Nozzles that pour material. Add, remove or change them at any time. */
  readonly emitters: SolidsEmitter[];
  readonly #options: SolidsLayerOptions;
  readonly #emitterFlow = new EmitterFlow();
  #appearance: AppearanceOptions;
  #running: Running | null = null;

  /** @internal */
  constructor(options: SolidsLayerOptions) {
    this.#options = options;
    this.#appearance = options.appearance ?? {};
    this.emitters = options.emitters ?? [];
  }

  /** 0 until the water has started. */
  get particleCount(): number {
    return this.#running?.simulation.particleCount ?? 0;
  }

  /** Changes only the given options. */
  setAppearance(options: Pick<AppearanceOptions, 'grain'>): void {
    this.#appearance = { ...this.#appearance, ...options };
    this.#running?.renderer.setAppearance(resolveAppearance(this.#appearance));
  }

  /** Called by the water. */
  attach(host: SolidsHost) {
    if (this.#running) {
      throw new SolidsError('invalid-option', 'This layer is already in use by another tank');
    }
    const performance = resolvePerformance(this.#options.performance);
    const pile = new Pile(this.#options, host.tank, performance);
    const { tank, tankOrigin, cellSize, timeStep, gridSize, isLooped } = host;
    const config = completeConfig(
      { tank, tankOrigin, cellSize, timeStep, gridSize, isLooped },
      pile.maxFill,
      performance.stepMargin,
    );
    const { seepage, erosionSpeed } = this.#options;
    const simulation = pile.createSimulation(host.device, config, host.gravity, {
      shared: host,
      seepage,
      erosionSpeed,
    });
    const renderer = new SolidsRenderer(
      simulation,
      { kind: 'layer' },
      {
        ...performance,
        appearance: resolveAppearance(this.#appearance),
        colliderWgsl: host.colliderWgsl,
      },
    );
    this.#running = { pile, simulation, renderer };

    return {
      beginFrame: (encoder: GPUCommandEncoder, frame: SolidsLayerFrame): void => {
        simulation.setGravity(frame.gravity);
        simulation.setStir(frame.stir);
        simulation.noticeColliders(frame.colliders);
        const seconds = frame.substeps * config.timeStep;
        pile.emit(simulation, this.#emitterFlow, this.emitters, seconds);
        simulation.beginFrame(encoder);
      },
      substep: (pass: GPUComputePassEncoder): void => {
        simulation.substep(pass);
        simulation.finishSubstep(pass);
      },
      render: (
        encoder: GPUCommandEncoder,
        camera: CameraFrame,
        size: { readonly width: number; readonly height: number },
      ) => {
        const [color, distance] = renderer.render(encoder, camera, size, 0);
        return { color: color!, distance: distance! };
      },
      occupies: (x: number, y: number, z: number): boolean => isFilled(pile.layers, x, y, z),
      reset: (): void => {
        simulation.clear();
        pile.pour(simulation);
      },
      destroy: (): void => {
        renderer.destroy();
        simulation.destroy();
        this.#running = null;
      },
    };
  }
}
