import type { Bindings } from '../gpu/pipeline';
import { StructArray } from '../gpu/struct';
import type { StageTimings } from '../gpu/timings';
import { add, scale, type Vec3 } from '../math/vec3';
import type { Collider } from '../simulation/collider';
import type { BorrowedCollider, GranularSimulation } from '../simulation/granular-simulation';
import {
  bodyWgsl,
  colliderStructWgsl,
  MAX_COLLIDERS,
  materialWgsl,
  particleWgsl,
} from '../simulation/layouts';
import colliderWgsl from '../simulation/shaders/collider.wgsl?raw';
import type { ResolvedAppearance } from './appearance';
import { parseColor } from './color';
import { FrameLayout } from './layouts';
import { LightMap } from './light-map';
import type { Model } from './model';
import { ModelRenderer, ShadowLayout } from './model-renderer';
import type { CameraFrame } from './orbit-camera';
import {
  bindResources,
  createPassPipeline,
  drawPass,
  TextureSet,
  type RenderPipeline,
} from './pipelines';
import cameraRayWgsl from './shaders/camera-ray.wgsl?raw';
import compositeWgsl from './shaders/composite.wgsl?raw';
import fullscreenWgsl from './shaders/fullscreen.wgsl?raw';
import grainWgsl from './shaders/grain.wgsl?raw';
import grainLookWgsl from './shaders/grain-look.wgsl?raw';
import groundWgsl from './shaders/ground.wgsl?raw';
import piecesWgsl from './shaders/pieces.wgsl?raw';
import particleQuadWgsl from './shaders/particle-quad.wgsl?raw';
import sceneWgsl from './shaders/scene.wgsl?raw';
import shrinkDepthWgsl from './shaders/shrink-depth.wgsl?raw';
import smoothDepthWgsl from './shaders/smooth-depth.wgsl?raw';
import sunWgsl from './shaders/sun.wgsl?raw';
import { VisibleParticles } from './visible-particles';

/** Drawn radius relative to the particle spacing. Below about 0.7, gaps show in the surface. */
const PARTICLE_RADIUS = 0.85;
const TILES_ACROSS = 8;
/** Relative to the tank height. */
const FLOOR_THICKNESS = 0.05;

const SURFACE_FORMAT = 'r32float';
const INDEX_FORMAT = 'r32uint';
const DEPTH_FORMAT = 'depth32float';
export const LAYER_COLOR_FORMAT = 'rgba16float';
export const LAYER_DISTANCE_FORMAT = 'r32float';

export interface RendererOptions {
  readonly appearance: ResolvedAppearance;
  /** Smooth the surface at half the size of the canvas. */
  readonly halfSurface?: boolean;
  /** Pixels across from which a loose particle is drawn in pieces, or 0 for never. */
  readonly largestGrain?: number;
  /** Frames between updates of the shadows. */
  readonly lightEvery?: number;
  readonly cullHidden?: boolean;
}

/** Where the picture goes: a canvas, or a color and distance layer for another renderer. */
export type RenderTarget =
  { readonly kind: 'canvas'; readonly format: GPUTextureFormat } | { readonly kind: 'layer' };

/** Textures and bind groups that depend on the canvas size. */
interface Targets {
  readonly textures: TextureSet;
  readonly raw: GPUTextureView;
  readonly surface: GPUTextureView;
  readonly scratch: GPUTextureView;
  readonly particles: GPUTextureView;
  readonly depth: GPUTextureView;
  readonly layer: readonly GPUTextureView[];
  readonly models: ReturnType<ModelRenderer['createImages']>;
  readonly shrink: Bindings | null;
  /** For each round and direction. The first pass reads the unsmoothed image. */
  readonly smooth: readonly (readonly Bindings[])[];
  readonly composite: Bindings;
}

interface Pipelines {
  readonly particles: RenderPipeline;
  readonly shrink: RenderPipeline;
  /** Two rounds, each horizontal and then vertical. */
  readonly smoothWide: readonly [RenderPipeline, RenderPipeline];
  readonly smoothFine: readonly [RenderPipeline, RenderPipeline];
  readonly composite: RenderPipeline;
}

/**
 * Draws a `GranularSimulation` in screen space.
 *
 * Particles become spheres, whose depth is smoothed into one surface. That gets the pattern of its
 * material, and shadows from the light map. See docs/architecture.md.
 */
export class SolidsRenderer {
  readonly #device: GPUDevice;
  readonly #simulation: GranularSimulation;
  readonly #target: RenderTarget;
  readonly #halfSurface: boolean;
  readonly #largestGrain: number;
  readonly #lightEvery: number;
  readonly #frame = new StructArray(FrameLayout);
  readonly #colors = new Float32Array(MAX_COLLIDERS * 4);
  readonly #frameBuffer: GPUBuffer;
  readonly #colorBuffer: GPUBuffer;
  readonly #sampler: GPUSampler;
  readonly #visible: VisibleParticles;
  readonly #lightMap: LightMap;
  readonly #models: ModelRenderer;
  readonly #pipelines: Pipelines;
  readonly #particleBindings: Bindings;
  #targets: Targets | null = null;
  #defaultColor: ResolvedAppearance['solid'] = [0, 0, 0];
  #frames = 0;
  #origin: Vec3 | null = null;
  #hasWindowMoved = false;

  constructor(simulation: GranularSimulation, target: RenderTarget, options: RendererOptions) {
    const { device } = simulation;
    this.#device = device;
    this.#simulation = simulation;
    this.#target = target;
    this.#halfSurface = options.halfSurface ?? false;
    this.#largestGrain = options.largestGrain ?? 0;
    this.#lightEvery = Math.max(Math.round(options.lightEvery ?? 1), 1);

    const uniformBuffer = (label: string, size: number) =>
      device.createBuffer({ label, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.#frameBuffer = uniformBuffer('grain frame', FrameLayout.size);
    this.#colorBuffer = uniformBuffer('collider colors', this.#colors.byteLength);
    this.#sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.#setConstants();
    this.setAppearance(options.appearance);

    this.#visible = new VisibleParticles(simulation, this.#frameBuffer, options.cullHidden ?? true);
    this.#lightMap = new LightMap(simulation, this.#visible, this.#frameBuffer);
    this.#models = new ModelRenderer(simulation, this.#frameBuffer);
    this.#pipelines = createPipelines(device, target, simulation.packed);
    this.#particleBindings = bindResources(device, this.#pipelines.particles, [
      { buffer: this.#frameBuffer },
      { buffer: simulation.particleBuffer },
      { buffer: this.#visible.list },
      { buffer: simulation.materialBuffer },
      { buffer: simulation.colliderBuffer },
      { buffer: simulation.colliders.bodies.bodyBuffer },
    ]);
  }

  /**
   * `lead` is how many substeps to draw ahead of the solver, 0 to 1. Without an `output`, the
   * picture goes to the layer textures, which are returned.
   */
  render(
    encoder: GPUCommandEncoder,
    camera: CameraFrame,
    size: { readonly width: number; readonly height: number },
    lead: number,
    output?: GPUTextureView,
    timings?: StageTimings,
  ): readonly GPUTextureView[] {
    const targets = this.#resize(size.width, size.height);
    this.#uploadFrame(camera, size, lead);
    this.#visible.record(encoder, timings);
    const isDue = this.#frames++ % this.#lightEvery === 0 || this.#hasWindowMoved;
    this.#hasWindowMoved = false;
    if (isDue) this.#lightMap.render(encoder, timings);

    const pipelines = this.#pipelines;
    drawPass(encoder, {
      pipeline: pipelines.particles,
      bindings: this.#particleBindings,
      targets: [targets.raw, targets.particles],
      depth: targets.depth,
      quads: this.#visible.draw,
      timing: timings?.pass('grains'),
    });
    if (targets.shrink) {
      drawPass(encoder, {
        pipeline: pipelines.shrink,
        bindings: targets.shrink,
        targets: [targets.surface],
        timing: timings?.pass('smoothing'),
      });
    }
    [pipelines.smoothWide, pipelines.smoothFine].forEach((round, i) => {
      round.forEach((pipeline, j) => {
        drawPass(encoder, {
          pipeline,
          bindings: targets.smooth[i]![j]!,
          targets: [j === 0 ? targets.scratch : targets.surface],
          timing: timings?.pass('smoothing'),
        });
      });
    });
    this.#models.render(encoder, targets.models, camera, timings);
    const finalTargets = output ? [output] : targets.layer;
    drawPass(encoder, {
      pipeline: pipelines.composite,
      bindings: targets.composite,
      targets: finalTargets,
      timing: timings?.pass('composite'),
    });
    return finalTargets;
  }

  destroy(): void {
    this.#frameBuffer.destroy();
    this.#colorBuffer.destroy();
    this.#visible.destroy();
    this.#lightMap.destroy();
    this.#models.destroy();
    this.#targets?.textures.destroy();
    this.#targets = null;
  }

  setAppearance(appearance: ResolvedAppearance): void {
    const { tank } = this.#simulation.config;
    this.#defaultColor = appearance.solid;
    this.#frame.set(0, {
      floorThickness: appearance.floor ? tank.height * FLOOR_THICKNESS : 0,
      floorColor: appearance.floor ?? [0, 0, 0],
      background: appearance.background,
      grain: appearance.grain,
    });
  }

  /**
   * In a layer, they are not drawn and only throw shadows. `borrowed` are those of the other engine.
   */
  setColliders(
    own: readonly (Collider | null)[],
    borrowed: readonly (BorrowedCollider | null)[] = [],
  ): void {
    const slots = [...own, ...borrowed];
    slots.forEach((collider, index) => {
      const color = collider?.color ? parseColor(collider.color) : this.#defaultColor;
      this.#colors.set(color, index * 4);
      this.#colors[index * 4 + 3] = collider?.visible === false ? 1 : 0;
    });
    this.#device.queue.writeBuffer(this.#colorBuffer, 0, this.#colors);

    const thin = slots.flatMap((collider, index) => (hasThinWalls(collider) ? [index + 1] : []));
    this.#frame.set(0, { thinWalls: [0, 1, 2, 3].map((i) => thin[i] ?? 0) });
  }

  setModels(models: readonly Model[]): void {
    this.#models.setModels(models);
  }

  /** Fills in the part of the frame uniforms that never changes. */
  #setConstants(): void {
    const { config } = this.#simulation;
    const { tank, tankOrigin, cellSize, particleSpacing, timeStep, gridSize, worldSize } = config;
    this.#frame.set(0, {
      particleRadius: particleSpacing * PARTICLE_RADIUS,
      cellSize,
      tankMin: tankOrigin,
      tankMax: add(tankOrigin, scale(worldSize, cellSize)),
      gridSize: [gridSize[0], gridSize[2]],
      isWindowed: config.isWindowed ? 1 : 0,
      tileSize: Math.max(tank.width, tank.depth) / TILES_ACROSS,
      speedUnit: cellSize / timeStep,
      hasGround: this.#simulation.hasGround ? 1 : 0,
    });
  }

  #placeWindow(): void {
    const { origin, config } = this.#simulation;
    if (origin === this.#origin) return;
    this.#origin = origin;
    this.#hasWindowMoved = true;
    const low = add(config.tankOrigin, scale(origin, config.cellSize));
    const high = add(low, scale(config.gridSize, config.cellSize));
    this.#frame.set(0, { windowMin: [low[0], low[2]], windowMax: [high[0], high[2]] });
  }

  #uploadFrame(
    camera: CameraFrame,
    size: { readonly width: number; readonly height: number },
    lead: number,
  ): void {
    this.#placeWindow();
    const radius = this.#simulation.config.particleSpacing * PARTICLE_RADIUS;
    this.#frame.set(0, {
      splitReach: this.#largestGrain
        ? (radius * size.height * camera.projection[5]!) / this.#largestGrain
        : 0,
      view: camera.view,
      projection: camera.projection,
      cameraPosition: camera.position,
      cameraForward: camera.forward,
      cameraRight: camera.right,
      cameraUp: camera.up,
      resolution: [size.width, size.height],
      lead,
    });
    this.#device.queue.writeBuffer(this.#frameBuffer, 0, this.#frame.data);
  }

  #resize(width: number, height: number): Targets {
    const current = this.#targets;
    if (current?.textures.width === width && current.textures.height === height) return current;
    current?.textures.destroy();

    const device = this.#device;
    const isLayer = this.#target.kind === 'layer';
    const downscale = this.#halfSurface ? 2 : 1;
    const textures = new TextureSet(device, width, height);
    const raw = textures.createView('raw surface', SURFACE_FORMAT);
    const surface = textures.createView('grain surface', SURFACE_FORMAT, downscale);
    const scratch = textures.createView('grain surface scratch', SURFACE_FORMAT, downscale);
    const particles = textures.createView('front particles', INDEX_FORMAT);
    const depth = textures.createView('grain depth', DEPTH_FORMAT);
    const layer = isLayer
      ? [
          textures.createView('grain layer color', LAYER_COLOR_FORMAT),
          textures.createView('grain layer distance', LAYER_DISTANCE_FORMAT),
        ]
      : [];

    const models = this.#models.createImages(textures);
    this.#models.invalidate();

    const frame = { buffer: this.#frameBuffer };
    const { shrink, smoothWide, smoothFine, composite } = this.#pipelines;
    const start = this.#halfSurface ? surface : raw;
    this.#targets = {
      textures,
      raw,
      surface,
      scratch,
      particles,
      depth,
      layer,
      models,
      shrink: this.#halfSurface ? bindResources(device, shrink, [raw]) : null,
      smooth: [smoothWide, smoothFine].map(([horizontal, vertical], i) => [
        bindResources(device, horizontal, [frame, i === 0 ? start : surface]),
        bindResources(device, vertical, [frame, scratch]),
      ]),
      composite: bindResources(device, composite, [
        frame,
        { buffer: this.#simulation.colliderBuffer },
        surface,
        raw,
        particles,
        this.#lightMap.output,
        this.#sampler,
        { buffer: this.#simulation.materialBuffer },
        { buffer: this.#simulation.groundBuffer },
        { buffer: this.#colorBuffer },
        { buffer: this.#models.shadowBuffer },
        this.#models.shadowMap,
        this.#models.shadowSampler,
        models.distance,
        models.color,
        models.normal,
        { buffer: this.#simulation.particleBuffer },
      ]),
    };
    return this.#targets;
  }
}

/** Open vessels that grains can be in. Those that they do not feel are left out. */
function hasThinWalls(collider: Collider | BorrowedCollider | null): boolean {
  if (!collider || ('waterOnly' in collider && collider.waterOnly)) return false;
  if ('hollow' in collider && collider.hollow) return true;
  return 'shape' in collider && (collider.shape === 'bucket' || collider.shape === 'container');
}

function createPipelines(device: GPUDevice, target: RenderTarget, packed: boolean): Pipelines {
  const smoothing = (directionX: number, directionY: number, skipsPixels: number) =>
    createPassPipeline(device, {
      label: 'smooth grains',
      code: [FrameLayout.wgsl, fullscreenWgsl, smoothDepthWgsl],
      geometry: 'fullscreen',
      targets: [{ format: SURFACE_FORMAT }],
      constants: { directionX, directionY, skipsPixels },
    });
  return {
    particles: createPassPipeline(device, {
      label: 'grains',
      code: [
        FrameLayout.wgsl,
        materialWgsl,
        particleWgsl(packed),
        colliderStructWgsl,
        colliderWgsl,
        bodyWgsl,
        grainWgsl,
        piecesWgsl,
        particleQuadWgsl,
      ],
      geometry: 'quads',
      targets: [{ format: SURFACE_FORMAT }, { format: INDEX_FORMAT }],
      depthFormat: DEPTH_FORMAT,
    }),
    shrink: createPassPipeline(device, {
      label: 'shrink grains',
      code: [fullscreenWgsl, shrinkDepthWgsl],
      geometry: 'fullscreen',
      targets: [{ format: SURFACE_FORMAT }],
    }),
    smoothWide: [smoothing(1, 0, 1), smoothing(0, 1, 1)],
    smoothFine: [smoothing(1, 0, 0), smoothing(0, 1, 0)],
    composite: createPassPipeline(device, {
      label: 'grain composite',
      code: [
        FrameLayout.wgsl,
        ShadowLayout.wgsl,
        colliderStructWgsl,
        colliderWgsl,
        materialWgsl,
        particleWgsl(packed),
        sunWgsl,
        fullscreenWgsl,
        cameraRayWgsl,
        grainWgsl,
        grainLookWgsl,
        groundWgsl,
        sceneWgsl,
        compositeWgsl,
      ],
      geometry: 'fullscreen',
      ...(target.kind === 'canvas'
        ? { targets: [{ format: target.format }] }
        : {
            fragment: 'layerMain',
            targets: [{ format: LAYER_COLOR_FORMAT }, { format: LAYER_DISTANCE_FORMAT }],
          }),
    }),
  };
}
