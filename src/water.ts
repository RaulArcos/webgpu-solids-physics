/**
 * Puts sand, dirt and other loose material into the tank of webgpu-water-physics.
 *
 * Nothing here imports that package. The types below describe what it hands to its extensions, so
 * both libraries stay independent.
 */
import { compileTogether } from './gpu/pipeline';
import { SolidsError } from './errors';
import type { Vec3 } from './math/vec3';
import {
  resolvePerformance,
  type PerformanceOptions,
  type PerformancePreset,
  type ResolvedPerformance,
} from './performance';
import { Pile, type PileOptions, type SolidsEmitter } from './pile';
import { resolveAppearance, type AppearanceOptions } from './rendering/appearance';
import type { Model } from './rendering/model';
import type { CameraFrame } from './rendering/orbit-camera';
import { SolidsRenderer } from './rendering/solids-renderer';
import type { Load } from './simulation/body';
import type { Collider } from './simulation/collider';
import { completeConfig, stepSeconds, type SharedGrid } from './simulation/config';
import { EmitterFlow } from './simulation/emitter';
import type {
  BorrowedCollider,
  GranularSimulation,
  SharedSolver,
  Stir,
} from './simulation/granular-simulation';
import { isFilled } from './simulation/seeding';

/** The part of `WaterHost` that is used here. */
export interface SolidsHost extends SharedGrid, SharedSolver {
  readonly device: GPUDevice;
  /** m/s² */
  readonly gravity: Vec3;
}

export interface SolidsLayerFrame {
  /** Seconds since the last frame. */
  readonly elapsed: number;
  readonly substeps: number;
  readonly gravity: Vec3;
  readonly stir: Stir | null;
  /** The collider of the water in each slot of its buffer. */
  readonly slots: readonly (BorrowedCollider | null)[];
}

/**
 * Options that the water decides are missing here: tank, detail, gravity and camera. The material uses
 * the grid of the water, so its number of particles follows from that.
 *
 * It also feels the colliders of the water, except for those with `waterOnly`, and `hollow` ones can
 * be filled.
 */
export interface SolidsLayerOptions extends PileOptions {
  appearance?: Pick<AppearanceOptions, 'grain'>;
  /**
   * The same as in `createSolids`, except for what belongs to the water: `stepMargin` only sets how
   * stiff the material is, and `autoResolution` and `timings` do nothing. Without `firmness`, the
   * material takes the same steps as the water. With it, `firmness` and `stepHeight` decide how many
   * steps it takes in each step of the water.
   */
  performance?: PerformancePreset | PerformanceOptions;
  /**
   * Solids that only the material feels, such as those of a digger. They are not drawn, so give them
   * a model. At most 16.
   */
  colliders?: Collider[];
  /** Triangle meshes to draw. */
  models?: Model[];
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
  /** Solids that only the material feels. Add, remove or move them at any time. */
  readonly colliders: Collider[];
  /** Triangle meshes to draw. Their `body` can also be a floating collider of the water. */
  readonly models: Model[];
  readonly #options: SolidsLayerOptions;
  readonly #emitterFlow = new EmitterFlow();
  #appearance: AppearanceOptions;
  #running: Running | null = null;

  /** @internal */
  constructor(options: SolidsLayerOptions) {
    this.#options = options;
    this.#appearance = options.appearance ?? {};
    this.emitters = options.emitters ?? [];
    this.colliders = options.colliders ?? [];
    this.models = options.models ?? [];
  }

  /** 0 until the water has started. */
  get particleCount(): number {
    return this.#running?.simulation.particleCount ?? 0;
  }

  /**
   * How hard the material pushes on a collider of the water, averaged over half a second. The weight
   * of what a boat carries is `-force[1]`.
   */
  loadOn(collider: BorrowedCollider): Load | undefined {
    return this.#running?.simulation.colliders.bodies.loadOn(collider);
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
    const { tank, tankOrigin, cellSize, gridSize, isLooped } = host;
    const steps = stepsPerWaterStep(host, this.#options.performance, performance, pile.height);
    const timeStep = host.timeStep / steps;
    const config = completeConfig(
      { tank, tankOrigin, cellSize, timeStep, gridSize, isLooped },
      pile.maxFill,
      performance.stepMargin,
    );
    const { seepage, erosionSpeed } = this.#options;
    const { result, compiled } = compileTogether(host.device, () => {
      const simulation = pile.createSimulation(host.device, config, host.gravity, {
        shared: host,
        stepsPerWaterStep: steps,
        seepage,
        erosionSpeed,
      });
      const renderer = new SolidsRenderer(
        simulation,
        { kind: 'layer' },
        { ...performance, appearance: resolveAppearance(this.#appearance) },
      );
      return { simulation, renderer };
    });
    const { simulation, renderer } = result;
    this.#running = { pile, simulation, renderer };

    // The water waits for it, but may fail before that.
    compiled.catch(() => undefined);

    return {
      ready: compiled,
      beginFrame: (encoder: GPUCommandEncoder, frame: SolidsLayerFrame): void => {
        simulation.setGravity(frame.gravity);
        simulation.setStir(frame.stir);
        simulation.borrowColliders(frame.slots);
        simulation.setColliders(this.colliders, frame.elapsed);
        renderer.setColliders(simulation.colliders.slots, frame.slots);
        const seconds = frame.substeps * host.timeStep;
        pile.emit(simulation, this.#emitterFlow, this.emitters, seconds);
        simulation.beginFrame(encoder);
      },
      substep: (pass: GPUComputePassEncoder): void => {
        for (let i = 1; i <= steps; i++) simulation.substep(pass, i === steps);
      },
      render: (
        encoder: GPUCommandEncoder,
        camera: CameraFrame,
        size: { readonly width: number; readonly height: number },
        ahead: number,
      ) => {
        renderer.setModels(this.models);
        const [color, distance] = renderer.render(encoder, camera, size, ahead * steps);
        simulation.colliders.recordRead(encoder);
        // The frame is submitted before any promise gets its turn.
        void Promise.resolve().then(() => simulation.colliders.finishRead());
        return { color: color!, distance: distance! };
      },
      // Water right on top of the grains would count as squeezed, and jump up.
      occupies: (x: number, y: number, z: number): boolean =>
        isFilled(pile.layers, x, y, z) || isFilled(pile.layers, x, y - cellSize / 2, z),
      reset: (): void => {
        simulation.clear();
        simulation.colliders.reset();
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

/** How many steps the material takes in each one of the water. */
function stepsPerWaterStep(
  { cellSize, timeStep, gravity, tank }: SolidsHost,
  asked: SolidsLayerOptions['performance'],
  { firmness, stepHeight, stepMargin }: ResolvedPerformance,
  fillHeight: number,
): number {
  if (typeof asked !== 'object' || asked.firmness === undefined) return 1;
  const height = stepHeight === 'fill' ? Math.max(fillHeight, 0.2 * tank.height) : tank.height;
  const longest = stepSeconds({ cellSize, gravity, height, firmness, stepMargin });
  return Math.max(Math.ceil(timeStep / longest - 0.05), 1);
}
