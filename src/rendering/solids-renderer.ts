import { StructArray } from '../gpu/struct';
import type { StageTimings } from '../gpu/timings';
import type { Collider } from '../simulation/collider';
import type { GranularSimulation } from '../simulation/granular-simulation';
import {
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
import type { CameraFrame } from './orbit-camera';
import { bindResources, createPassPipeline, drawPass, TextureSet } from './pipelines';
import cameraRayWgsl from './shaders/camera-ray.wgsl?raw';
import compositeWgsl from './shaders/composite.wgsl?raw';
import fullscreenWgsl from './shaders/fullscreen.wgsl?raw';
import grainWgsl from './shaders/grain.wgsl?raw';
import groundWgsl from './shaders/ground.wgsl?raw';
import particleQuadWgsl from './shaders/particle-quad.wgsl?raw';
import sceneWgsl from './shaders/scene.wgsl?raw';
import shrinkDepthWgsl from './shaders/shrink-depth.wgsl?raw';
import smoothDepthWgsl from './shaders/smooth-depth.wgsl?raw';
import sunWgsl from './shaders/sun.wgsl?raw';
import { VisibleParticles } from './visible-particles';

/** Drawn radius relative to the particle spacing. Below about 0.7, gaps show in the surface. */
const PARTICLE_RADIUS = 0.85;
/** Each iteration blurs once horizontally and once vertically. */
const SMOOTHING_ITERATIONS = 2;
const TILES_ACROSS = 8;
/** Relative to the tank height. */
const FLOOR_THICKNESS = 0.05;

const SURFACE_FORMAT = 'r32float';
const ALBEDO_FORMAT = 'rgba8unorm';
const DEPTH_FORMAT = 'depth32float';
export const LAYER_COLOR_FORMAT = 'rgba16float';
export const LAYER_DISTANCE_FORMAT = 'r32float';

export interface RendererOptions {
  readonly appearance: ResolvedAppearance;
  /** Smooth the surface at half the size of the canvas. */
  readonly halfSurface?: boolean;
  /** Frames between updates of the shadows. */
  readonly lightEvery?: number;
  readonly cullHidden?: boolean;
  /** WGSL that declares colliders, if another engine owns them. */
  readonly colliderWgsl?: string;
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
  readonly albedo: GPUTextureView;
  readonly depth: GPUTextureView;
  readonly layer: readonly GPUTextureView[];
  readonly shrink: GPUBindGroup | null;
  /** The first pass reads the unsmoothed image, the later ones the result so far. */
  readonly smoothFirst: GPUBindGroup;
  readonly smoothHorizontal: GPUBindGroup;
  readonly smoothVertical: GPUBindGroup;
  readonly composite: GPUBindGroup;
}

interface Pipelines {
  readonly particles: GPURenderPipeline;
  readonly shrink: GPURenderPipeline;
  readonly smoothHorizontal: GPURenderPipeline;
  readonly smoothVertical: GPURenderPipeline;
  readonly composite: GPURenderPipeline;
}

/**
 * Draws a `GranularSimulation` in screen space.
 *
 * Particles become spheres that carry the color of many small grains. Their depth is smoothed into
 * one surface, which is then lit with shadows from the light map. See docs/architecture.md.
 */
export class SolidsRenderer {
  readonly #device: GPUDevice;
  readonly #simulation: GranularSimulation;
  readonly #target: RenderTarget;
  readonly #halfSurface: boolean;
  readonly #lightEvery: number;
  readonly #frame = new StructArray(FrameLayout);
  readonly #colors = new Float32Array(MAX_COLLIDERS * 4);
  readonly #frameBuffer: GPUBuffer;
  readonly #colorBuffer: GPUBuffer;
  readonly #sampler: GPUSampler;
  readonly #visible: VisibleParticles;
  readonly #lightMap: LightMap;
  readonly #pipelines: Pipelines;
  readonly #particleBindings: GPUBindGroup;
  #targets: Targets | null = null;
  #defaultColor: ResolvedAppearance['solid'] = [0, 0, 0];
  #frames = 0;

  constructor(simulation: GranularSimulation, target: RenderTarget, options: RendererOptions) {
    const { device } = simulation;
    this.#device = device;
    this.#simulation = simulation;
    this.#target = target;
    this.#halfSurface = options.halfSurface ?? false;
    this.#lightEvery = Math.max(Math.round(options.lightEvery ?? 1), 1);

    const uniformBuffer = (label: string, size: number) =>
      device.createBuffer({ label, size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.#frameBuffer = uniformBuffer('grain frame', FrameLayout.size);
    this.#colorBuffer = uniformBuffer('collider colors', this.#colors.byteLength);
    this.#sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.#setConstants();
    this.setAppearance(options.appearance);

    this.#visible = new VisibleParticles(simulation, options.cullHidden ?? true);
    this.#lightMap = new LightMap(simulation, this.#visible, this.#frameBuffer);
    this.#pipelines = createPipelines(
      device,
      target,
      simulation.packed,
      options.colliderWgsl ?? colliderStructWgsl + colliderWgsl,
    );
    this.#particleBindings = bindResources(device, this.#pipelines.particles, [
      { buffer: this.#frameBuffer },
      { buffer: simulation.particleBuffer },
      { buffer: this.#visible.list },
      { buffer: simulation.materialBuffer },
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
    if (this.#frames++ % this.#lightEvery === 0) this.#lightMap.render(encoder, timings);

    const pipelines = this.#pipelines;
    drawPass(encoder, {
      pipeline: pipelines.particles,
      bindings: this.#particleBindings,
      targets: [targets.raw, targets.albedo],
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
    for (let i = 0; i < SMOOTHING_ITERATIONS; i++) {
      drawPass(encoder, {
        pipeline: pipelines.smoothHorizontal,
        bindings: i === 0 ? targets.smoothFirst : targets.smoothHorizontal,
        targets: [targets.scratch],
        timing: timings?.pass('smoothing'),
      });
      drawPass(encoder, {
        pipeline: pipelines.smoothVertical,
        bindings: targets.smoothVertical,
        targets: [targets.surface],
        timing: timings?.pass('smoothing'),
      });
    }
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

  /** Only needed on a canvas, where this renderer draws the colliders itself. */
  setColliders(slots: readonly (Collider | null)[]): void {
    slots.forEach((collider, index) => {
      const color = collider?.color ? parseColor(collider.color) : this.#defaultColor;
      this.#colors.set(color, index * 4);
    });
    this.#device.queue.writeBuffer(this.#colorBuffer, 0, this.#colors);
  }

  /** Fills in the part of the frame uniforms that never changes. */
  #setConstants(): void {
    const { tank, tankOrigin, cellSize, particleSpacing } = this.#simulation.config;
    this.#frame.set(0, {
      particleRadius: particleSpacing * PARTICLE_RADIUS,
      cellSize,
      tankMin: tankOrigin,
      tankMax: [tank.width / 2, tank.height, tank.depth / 2],
      tileSize: Math.max(tank.width, tank.depth) / TILES_ACROSS,
      hasGround: this.#simulation.hasGround ? 1 : 0,
    });
  }

  #uploadFrame(
    camera: CameraFrame,
    size: { readonly width: number; readonly height: number },
    lead: number,
  ): void {
    this.#frame.set(0, {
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
    const albedo = textures.createView('grain albedo', ALBEDO_FORMAT);
    const depth = textures.createView('grain depth', DEPTH_FORMAT);
    const layer = isLayer
      ? [
          textures.createView('grain layer color', LAYER_COLOR_FORMAT),
          textures.createView('grain layer distance', LAYER_DISTANCE_FORMAT),
        ]
      : [];

    const frame = { buffer: this.#frameBuffer };
    const { shrink, smoothHorizontal, smoothVertical, composite } = this.#pipelines;
    this.#targets = {
      textures,
      raw,
      surface,
      scratch,
      albedo,
      depth,
      layer,
      shrink: this.#halfSurface ? bindResources(device, shrink, [raw]) : null,
      smoothFirst: bindResources(device, smoothHorizontal, [
        frame,
        this.#halfSurface ? surface : raw,
      ]),
      smoothHorizontal: bindResources(device, smoothHorizontal, [frame, surface]),
      smoothVertical: bindResources(device, smoothVertical, [frame, scratch]),
      composite: bindResources(device, composite, [
        frame,
        { buffer: this.#simulation.colliderBuffer },
        surface,
        raw,
        albedo,
        this.#lightMap.output,
        this.#sampler,
        { buffer: this.#simulation.materialBuffer },
        { buffer: this.#simulation.groundBuffer },
        isLayer ? null : { buffer: this.#colorBuffer },
      ]),
    };
    return this.#targets;
  }
}

function createPipelines(
  device: GPUDevice,
  target: RenderTarget,
  packed: boolean,
  colliderModule: string,
): Pipelines {
  const smoothing = (directionX: number, directionY: number) =>
    createPassPipeline(device, {
      label: 'smooth grains',
      code: [FrameLayout.wgsl, fullscreenWgsl, smoothDepthWgsl],
      geometry: 'fullscreen',
      targets: [{ format: SURFACE_FORMAT }],
      constants: { directionX, directionY },
    });
  return {
    particles: createPassPipeline(device, {
      label: 'grains',
      code: [FrameLayout.wgsl, materialWgsl, particleWgsl(packed), grainWgsl, particleQuadWgsl],
      geometry: 'quads',
      targets: [{ format: SURFACE_FORMAT }, { format: ALBEDO_FORMAT }],
      depthFormat: DEPTH_FORMAT,
    }),
    shrink: createPassPipeline(device, {
      label: 'shrink grains',
      code: [fullscreenWgsl, shrinkDepthWgsl],
      geometry: 'fullscreen',
      targets: [{ format: SURFACE_FORMAT }],
    }),
    smoothHorizontal: smoothing(1, 0),
    smoothVertical: smoothing(0, 1),
    composite: createPassPipeline(device, {
      label: 'grain composite',
      code: [
        FrameLayout.wgsl,
        colliderModule,
        materialWgsl,
        sunWgsl,
        fullscreenWgsl,
        cameraRayWgsl,
        grainWgsl,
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
