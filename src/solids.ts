import { SolidsError } from './errors';
import { FrameLoop } from './frame-loop';
import { buildOnGpu, requestDevice } from './gpu/device';
import { StageTimings } from './gpu/timings';
import { PointerControls, type InteractionOptions } from './interaction/pointer-controls';
import { NO_ROTATION } from './math/quaternion';
import type { Vec3 } from './math/vec3';
import {
  ResolutionGovernor,
  resolvePerformance,
  type PerformanceOptions,
  type PerformancePreset,
  type ResolvedPerformance,
} from './performance';
import {
  chooseCellCount,
  Pile,
  type DetailOptions,
  type PileOptions,
  type SolidsEmitter,
} from './pile';
import { resolveAppearance, type AppearanceOptions } from './rendering/appearance';
import { OrbitCamera, type CameraOptions } from './rendering/orbit-camera';
import type { Model } from './rendering/model';
import { SolidsRenderer } from './rendering/solids-renderer';
import type { Body } from './simulation/body';
import type { Collider } from './simulation/collider';
import { createSimulationConfig, type TankSize } from './simulation/config';
import { EmitterFlow } from './simulation/emitter';
import { FixedStepClock } from './simulation/fixed-step-clock';
import type { GranularSimulation } from './simulation/granular-simulation';
import type { Pose } from './simulation/pose';

/**
 * Lengths are in metres and time in seconds. The origin is the centre of the tank floor, with Y up.
 */
export interface SolidsOptions extends PileOptions, DetailOptions {
  /** Inner size of the tank. Rounded slightly so the walls fit the simulation grid. */
  tank?: TankSize;
  /** m/s² */
  gravity?: Vec3;
  colliders?: Collider[];
  /** Things to draw that the material does not feel. */
  models?: Model[];
  appearance?: AppearanceOptions;
  camera?: CameraOptions;
  interaction?: InteractionOptions;
  /** Which optimizations to use: the name of a preset, or each one by itself. */
  performance?: PerformancePreset | PerformanceOptions;
  /** Start running right away. */
  autoplay?: boolean;
  /** Canvas pixels per CSS pixel. Lower is faster. */
  pixelRatio?: number;
  /**
   * Lowest frame rate at which things still move at their real speed. Below it, they slow down. A
   * lower value keeps the speed on slow devices, but costs them more frames.
   */
  realTimeFps?: number;
  /** Called if the GPU goes away or refuses a command while running. Everything is destroyed. */
  onError?: (error: SolidsError) => void;
}

/** `elapsed` is the seconds since the last frame. */
export type FrameCallback = (elapsed: number) => void;

const DEFAULT_TANK: TankSize = { width: 2, height: 1, depth: 1 };
/** Just under 60, which leaves some room for jitter. */
const DEFAULT_REAL_TIME_FPS = 58;
/** Rendering above 1 on ordinary screens smooths the edges. Above 2 only costs time. */
const PIXEL_RATIO_RANGE = [1.5, 2] as const;

/** Creates a simulation that draws into `canvas`. Rejects with a `SolidsError`. */
export async function createSolids(
  canvas: HTMLCanvasElement,
  options: SolidsOptions = {},
): Promise<Solids> {
  const device = await requestDevice();
  try {
    const solids = await buildOnGpu(device, () => new Solids(device, canvas, options));
    solids.show();
    if (options.autoplay ?? true) solids.play();
    return solids;
  } catch (error) {
    device.destroy();
    throw error;
  }
}

/** A running simulation. Create one with `createSolids`. */
export class Solids {
  /** Actual tank size, after rounding. */
  readonly tank: TankSize;
  /** Solid objects in the tank. Add, remove or move them at any time. At most 32 are used. */
  readonly colliders: Collider[];
  /** Triangle meshes to draw, for example over invisible colliders. At most 256. */
  readonly models: Model[];
  /** Nozzles that pour material. Add, remove or change them at any time. */
  readonly emitters: SolidsEmitter[];
  readonly camera: OrbitCamera;

  readonly #device: GPUDevice;
  readonly #canvas: HTMLCanvasElement;
  readonly #context: GPUCanvasContext;
  readonly #pile: Pile;
  readonly #simulation: GranularSimulation;
  readonly #renderer: SolidsRenderer;
  readonly #clock: FixedStepClock;
  readonly #emitterFlow = new EmitterFlow();
  readonly #controls: PointerControls;
  readonly #loop: FrameLoop;
  readonly #resizeObserver: ResizeObserver;
  readonly #frameCallbacks = new Set<FrameCallback>();
  readonly #pixelRatio: number;
  readonly #performance: ResolvedPerformance;
  readonly #governor: ResolutionGovernor | null;
  readonly #timings: StageTimings | undefined;
  #appearance: AppearanceOptions;
  #gravity: Vec3;
  #time = 0;
  #pictureTime = 0;
  #destroyed = false;

  /** @internal */
  constructor(device: GPUDevice, canvas: HTMLCanvasElement, options: SolidsOptions) {
    const { gravity = [0, -9.81, 0], realTimeFps = DEFAULT_REAL_TIME_FPS } = options;
    if (!(realTimeFps > 0)) {
      throw new SolidsError('invalid-option', 'realTimeFps must be greater than 0');
    }
    const performance = resolvePerformance(options.performance);
    const requested = options.tank ?? DEFAULT_TANK;
    // The first pile only measures. The walls move a little when the tank is fitted to the grid.
    const draft = new Pile(options, requested, performance);
    const config = createSimulationConfig({
      tank: requested,
      cells: chooseCellCount(options, draft),
      gravity,
      maxFill: draft.maxFill,
      stepMargin: performance.stepMargin,
      firmness: performance.firmness,
      stepHeight: performance.stepHeight === 'fill' && draft.height > 0 ? draft.height : undefined,
    });
    this.#appearance = options.appearance ?? {};
    const appearance = resolveAppearance(this.#appearance);

    const context = canvas.getContext('webgpu');
    if (!context) {
      throw new SolidsError('unsupported', 'The canvas already has a different kind of context');
    }
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'premultiplied' });

    this.#device = device;
    this.#canvas = canvas;
    this.#context = context;
    this.#gravity = gravity;
    this.#performance = performance;
    this.#governor =
      performance.autoResolution && new ResolutionGovernor(performance.autoResolution);
    this.#timings = performance.timings ? new StageTimings(device) : undefined;
    this.#pixelRatio =
      options.pixelRatio ??
      Math.min(Math.max(devicePixelRatio, PIXEL_RATIO_RANGE[0]), PIXEL_RATIO_RANGE[1]);
    this.tank = config.tank;
    this.colliders = options.colliders ?? [];
    this.models = options.models ?? [];
    this.emitters = options.emitters ?? [];

    const { width, height, depth } = config.tank;
    const tankMin = config.tankOrigin;
    const tankMax: Vec3 = [width / 2, height, depth / 2];
    this.camera = new OrbitCamera(tankMin, tankMax, options.camera);
    this.#pile = new Pile(options, config.tank, performance);
    this.#simulation = this.#pile.createSimulation(device, config, gravity);
    this.#renderer = new SolidsRenderer(
      this.#simulation,
      { kind: 'canvas', format },
      { ...performance, appearance },
    );
    this.#clock = new FixedStepClock(config.timeStep, 1 / realTimeFps);
    this.#controls = new PointerControls(canvas, this.camera, tankMin, tankMax, {
      stir: options.interaction?.stir ?? true,
      orbit: options.interaction?.orbit ?? true,
    });
    this.reset();

    const fail = (error: SolidsError) => {
      if (this.#destroyed) return;
      this.destroy();
      options.onError?.(error);
    };
    void device.lost.then((info) => {
      // Destroyed on purpose, for example because `createSolids` failed.
      if (info.reason !== 'destroyed') fail(new SolidsError('device-lost', info.message));
    });
    // A refused command would come back every frame, with nothing on the screen moving.
    device.addEventListener('uncapturederror', ({ error }) => {
      fail(new SolidsError('gpu-error', error.message));
    });

    this.#loop = new FrameLoop(canvas, (elapsed) => this.#advance(elapsed));
    this.#resizeObserver = new ResizeObserver(() => this.#resize());
  }

  /**
   * Draws from now on. Before all shaders have compiled, that would hold up the page.
   * @internal
   */
  show(): void {
    this.#resizeObserver.observe(this.#canvas);
  }

  get gravity(): Vec3 {
    return this.#gravity;
  }

  /** Tilt or change gravity while running. Stay close to the starting strength. */
  set gravity(value: Vec3) {
    this.#gravity = value;
  }

  /** Changes only the given options. */
  setAppearance(options: AppearanceOptions): void {
    this.#appearance = { ...this.#appearance, ...options };
    this.#renderer.setAppearance(resolveAppearance(this.#appearance));
  }

  get particleCount(): number {
    return this.#simulation.particleCount;
  }

  /** Seconds simulated so far. Falls behind the real time when the GPU cannot keep up. */
  get time(): number {
    return this.#time;
  }

  /** Share of the full resolution in use. Below 1 only with `autoResolution`. */
  get resolutionScale(): number {
    return this.#governor?.scale ?? 1;
  }

  /**
   * Average GPU milliseconds per frame of each stage. Empty without `performance.timings`, or when
   * the browser cannot measure it.
   */
  get timings(): ReadonlyMap<string, number> {
    return this.#timings?.results ?? new Map();
  }

  /**
   * The simulated second that the next picture shows. In `onFrame`, that is a little after `time`,
   * since nothing has moved yet.
   */
  get pictureTime(): number {
    return this.#pictureTime;
  }

  /**
   * Where a body or a loose collider is in the next picture. Its own `position` comes back from the GPU a
   * few frames late, which makes a camera that follows something fast stutter. This makes up for that.
   */
  poseOf(solid: Body | Collider): Pose {
    const { position, rotation = NO_ROTATION } = solid;
    return this.#simulation.colliders.poseAt(solid, this.#pictureTime) ?? { position, rotation };
  }

  get playing(): boolean {
    return this.#loop.running;
  }

  play(): void {
    if (!this.#destroyed) this.#loop.running = true;
  }

  pause(): void {
    this.#loop.running = false;
  }

  /** Puts everything back to how it started. */
  reset(): void {
    this.#simulation.clear();
    this.#simulation.colliders.reset();
    this.#pile.pour(this.#simulation);
  }

  /** Runs `callback` before every frame, for example to move colliders. Returns a stop function. */
  onFrame(callback: FrameCallback): () => void {
    this.#frameCallbacks.add(callback);
    return () => this.#frameCallbacks.delete(callback);
  }

  /** Stops the simulation and frees the GPU memory. */
  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#loop.destroy();
    this.#resizeObserver.disconnect();
    this.#controls.destroy();
    this.#renderer.destroy();
    this.#simulation.destroy();
    this.#timings?.destroy();
    this.#context.unconfigure();
    this.#device.destroy();
  }

  #advance(elapsed: number): void {
    this.#pictureTime = this.#time + this.#drawnAfter(elapsed);
    for (const callback of this.#frameCallbacks) callback(elapsed);
    if (this.#destroyed) return;
    if (this.#governor?.update(elapsed)) this.#setCanvasSize();

    const { config } = this.#simulation;
    const substeps = this.#clock.advance(elapsed);
    const simulated = substeps * config.timeStep;
    this.#time += simulated;
    this.#simulation.setGravity(this.#gravity);
    this.#simulation.setStir(this.#controls.stir(elapsed));
    this.#simulation.setColliders(this.colliders, elapsed);
    this.#pile.emit(this.#simulation, this.#emitterFlow, this.emitters, simulated);

    this.#submit((encoder) => {
      this.#simulation.step(encoder, substeps, this.#timings);
      this.#simulation.colliders.recordRead(encoder);
      this.#render(encoder);
      this.#timings?.record(encoder);
    });
    this.#simulation.colliders.finishRead(this.#time);
    this.#timings?.finish();
  }

  /** Seconds between the last substep so far and what is drawn at the end of this frame. */
  #drawnAfter(elapsed: number): number {
    const due = this.#clock.due(elapsed);
    const { timeStep } = this.#clock;
    return this.#performance.smoothMotion ? due : Math.floor(due / timeStep) * timeStep;
  }

  #resize(): void {
    // Resizing clears the canvas, so draw again even while paused.
    if (this.#setCanvasSize()) this.#submit((encoder) => this.#render(encoder));
  }

  #setCanvasSize(): boolean {
    const { clientWidth, clientHeight } = this.#canvas;
    if (clientWidth === 0 || clientHeight === 0) return false;
    const limit = this.#device.limits.maxTextureDimension2D;
    const ratio = this.#pixelRatio * this.resolutionScale;
    this.#canvas.width = Math.min(Math.round(clientWidth * ratio), limit);
    this.#canvas.height = Math.min(Math.round(clientHeight * ratio), limit);
    return true;
  }

  #render(encoder: GPUCommandEncoder): void {
    const { width, height } = this.#canvas;
    this.#renderer.setColliders(this.#simulation.colliders.slots);
    this.#renderer.setModels(this.models);
    this.#renderer.render(
      encoder,
      this.camera.frame(width / height),
      { width, height },
      this.#performance.smoothMotion ? this.#clock.progress : 0,
      this.#context.getCurrentTexture().createView(),
      this.#timings,
    );
  }

  #submit(record: (encoder: GPUCommandEncoder) => void): void {
    const encoder = this.#device.createCommandEncoder({ label: 'solids frame' });
    record(encoder);
    this.#device.queue.submit([encoder.finish()]);
  }
}
