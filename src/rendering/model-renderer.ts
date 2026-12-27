import { SolidsError } from '../errors';
import { defineStruct, StructArray } from '../gpu/struct';
import type { StageTimings } from '../gpu/timings';
import { lookAt, multiplyMatrices, orthographic } from '../math/mat4';
import { NO_ROTATION, rotateVector } from '../math/quaternion';
import { add, length, normalize, scale, subtract, type Vec3 } from '../math/vec3';
import type { GranularSimulation } from '../simulation/granular-simulation';
import { bodyWgsl } from '../simulation/layouts';
import { FrameLayout } from './layouts';
import type { Mesh, Model } from './model';
import { TextureSet } from './pipelines';
import modelWgsl from './shaders/model.wgsl?raw';

const MAX_MODELS = 256;
/** Pixels along each side of the shadow map. */
const SHADOW_SIZE = 2048;
/** The same as in sun.wgsl. */
const SUN: Vec3 = normalize([0.42, 0.82, 0.38]);

const DISTANCE_FORMAT = 'r32float';
const COLOR_FORMAT = 'rgba8unorm';
const NORMAL_FORMAT = 'rgba16float';
const DEPTH_FORMAT = 'depth32float';

const InstanceLayout = defineStruct('Instance', {
  position: 'vec3f',
  /** Index of the body plus 1, or 0 for none. */
  body: 'u32',
  rotation: 'vec4f',
});

/** Where the shadow map is. */
export const ShadowLayout = defineStruct('ShadowFrame', {
  /** World space to the shadow map. */
  projection: 'mat4x4f',
  /** Metres that one pixel covers, or 0 if there are no models. */
  pixel: 'f32',
});

interface Uploaded {
  readonly buffer: GPUBuffer;
  readonly vertices: number;
  readonly radius: number;
}

/** What the final image needs to know about the models. */
export interface ModelImages {
  readonly distance: GPUTextureView;
  readonly color: GPUTextureView;
  readonly normal: GPUTextureView;
}

/** Draws models into images of distance, color and normal, and their shadows into a shadow map. */
export class ModelRenderer {
  readonly shadowBuffer: GPUBuffer;
  readonly shadowMap: GPUTextureView;
  readonly shadowSampler: GPUSampler;
  readonly #device: GPUDevice;
  readonly #simulation: GranularSimulation;
  readonly #instances = new StructArray(InstanceLayout, MAX_MODELS);
  readonly #shadow = new StructArray(ShadowLayout);
  readonly #instanceBuffer: GPUBuffer;
  readonly #frameBuffer: GPUBuffer;
  readonly #shadowTexture: GPUTexture;
  readonly #meshes = new Map<Mesh, Uploaded>();
  #pipelines: {
    readonly image: GPURenderPipeline;
    readonly shadow: GPURenderPipeline;
    readonly imageBindings: GPUBindGroup;
    readonly shadowBindings: GPUBindGroup;
  } | null = null;
  #shown: readonly Model[] = [];
  #hadModels = true;

  constructor(simulation: GranularSimulation, frameBuffer: GPUBuffer) {
    const { device } = simulation;
    this.#device = device;
    this.#simulation = simulation;
    this.#frameBuffer = frameBuffer;
    const { STORAGE, UNIFORM, COPY_DST } = GPUBufferUsage;
    this.#instanceBuffer = device.createBuffer({
      label: 'models',
      size: InstanceLayout.size * MAX_MODELS,
      usage: STORAGE | COPY_DST,
    });
    this.shadowBuffer = device.createBuffer({
      label: 'model shadow frame',
      size: ShadowLayout.size,
      usage: UNIFORM | COPY_DST,
    });
    this.#shadowTexture = device.createTexture({
      label: 'model shadows',
      format: DEPTH_FORMAT,
      size: [SHADOW_SIZE, SHADOW_SIZE],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.shadowMap = this.#shadowTexture.createView();
    this.shadowSampler = device.createSampler({
      compare: 'less',
      magFilter: 'linear',
      minFilter: 'linear',
    });
  }

  /** Call before rendering. */
  setModels(models: readonly Model[]): void {
    this.#shown = models.filter((model) => model.visible !== false);
    if (this.#shown.length > MAX_MODELS) {
      throw new SolidsError('invalid-option', `At most ${MAX_MODELS} models can be drawn`);
    }
    const used = new Set(models.map((model) => model.mesh));
    for (const [mesh, { buffer }] of this.#meshes) {
      if (used.has(mesh)) continue;
      buffer.destroy();
      this.#meshes.delete(mesh);
    }
    for (const mesh of used) {
      if (!this.#meshes.has(mesh)) this.#meshes.set(mesh, this.#upload(mesh));
    }
    if (this.#shown.length === 0) return;

    this.#shown.forEach((model, index) => {
      const body = model.body ? this.#simulation.colliders.bodies.indexOf(model.body) : -1;
      this.#instances.set(index, {
        position: model.position ?? [0, 0, 0],
        rotation: model.rotation ?? NO_ROTATION,
        body: body + 1,
      });
    });
    const bytes = InstanceLayout.size * this.#shown.length;
    this.#device.queue.writeBuffer(this.#instanceBuffer, 0, this.#instances.data, 0, bytes);
  }

  /** Creates the images that `render` fills, as large as the canvas. */
  createImages(textures: TextureSet): ModelImages & { readonly depth: GPUTextureView } {
    return {
      distance: textures.createView('model distance', DISTANCE_FORMAT),
      color: textures.createView('model color', COLOR_FORMAT),
      normal: textures.createView('model normal', NORMAL_FORMAT),
      depth: textures.createView('model depth', DEPTH_FORMAT),
    };
  }

  render(
    encoder: GPUCommandEncoder,
    images: ModelImages & { readonly depth: GPUTextureView },
    timings?: StageTimings,
  ): void {
    const hasModels = this.#shown.length > 0;
    // Once more without models, to clear the images.
    if (!hasModels && !this.#hadModels) return;
    this.#hadModels = hasModels;
    this.#placeShadow();
    const pipelines = hasModels ? (this.#pipelines ??= this.#createPipelines()) : null;

    const shadowPass = encoder.beginRenderPass({
      label: 'model shadows',
      colorAttachments: [],
      depthStencilAttachment: {
        view: this.shadowMap,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'store',
      },
      ...timings?.pass('models'),
    });
    if (pipelines) this.#draw(shadowPass, pipelines.shadow, pipelines.shadowBindings);
    shadowPass.end();

    const imagePass = encoder.beginRenderPass({
      label: 'models',
      colorAttachments: [images.distance, images.color, images.normal].map((view) => ({
        view,
        loadOp: 'clear',
        storeOp: 'store',
      })),
      depthStencilAttachment: {
        view: images.depth,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
      ...timings?.pass('models'),
    });
    if (pipelines) this.#draw(imagePass, pipelines.image, pipelines.imageBindings);
    imagePass.end();
  }

  /** New images have to be cleared at least once. */
  invalidate(): void {
    this.#hadModels = true;
  }

  destroy(): void {
    this.#instanceBuffer.destroy();
    this.shadowBuffer.destroy();
    this.#shadowTexture.destroy();
    for (const { buffer } of this.#meshes.values()) buffer.destroy();
    this.#meshes.clear();
  }

  #draw(pass: GPURenderPassEncoder, pipeline: GPURenderPipeline, bindings: GPUBindGroup): void {
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindings);
    this.#shown.forEach((model, index) => {
      const { buffer, vertices } = this.#meshes.get(model.mesh)!;
      pass.setVertexBuffer(0, buffer);
      pass.draw(vertices, 1, 0, index);
    });
  }

  /** Fits the shadow map around all models, seen from the sun. */
  #placeShadow(): void {
    const spheres = this.#shown.map(({ mesh, body, position = [0, 0, 0] }) => ({
      center: body
        ? add(body.position, rotateVector(body.rotation ?? NO_ROTATION, position))
        : position,
      radius: this.#meshes.get(mesh)!.radius,
    }));
    if (spheres.length === 0) {
      this.#shadow.set(0, { pixel: 0 });
    } else {
      const corner = (side: 1 | -1) =>
        ([0, 1, 2] as const).map((axis) =>
          spheres.reduce(
            (most, { center, radius }) =>
              side * Math.max(side * most, side * center[axis] + radius),
            -side * Infinity,
          ),
        ) as unknown as Vec3;
      const [low, high] = [corner(-1), corner(1)];
      const center = scale(add(low, high), 0.5);
      // Whole steps, so that shadows do not shimmer when the size changes a little.
      const radius = Math.ceil(length(subtract(high, low)) / 2 + 0.5);
      const eye = add(center, scale(SUN, radius));
      this.#shadow.set(0, {
        projection: multiplyMatrices(orthographic(radius, 0, 2 * radius), lookAt(eye, center)),
        pixel: (2 * radius) / SHADOW_SIZE,
      });
    }
    this.#device.queue.writeBuffer(this.shadowBuffer, 0, this.#shadow.data);
  }

  #upload({ positions, normals, colors }: Mesh): Uploaded {
    const vertices = positions.length / 3;
    if (
      vertices % 3 !== 0 ||
      normals.length !== positions.length ||
      colors.length !== vertices * 4
    ) {
      throw new SolidsError('invalid-option', 'The arrays of a mesh do not have matching lengths');
    }
    const data = new Float32Array(vertices * 10);
    let radius = 0;
    for (let i = 0; i < vertices; i++) {
      const position = positions.subarray(i * 3, i * 3 + 3);
      data.set(position, i * 10);
      data.set(normals.subarray(i * 3, i * 3 + 3), i * 10 + 3);
      data.set(colors.subarray(i * 4, i * 4 + 4), i * 10 + 6);
      radius = Math.max(radius, Math.hypot(...position));
    }
    const buffer = this.#device.createBuffer({
      label: 'mesh',
      size: Math.max(data.byteLength, 4),
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    this.#device.queue.writeBuffer(buffer, 0, data);
    return { buffer, vertices, radius };
  }

  /** Only built once there is something to draw. */
  #createPipelines() {
    const device = this.#device;
    const module = device.createShaderModule({
      label: 'models',
      code: [FrameLayout.wgsl, InstanceLayout.wgsl, ShadowLayout.wgsl, bodyWgsl, modelWgsl].join(
        '\n',
      ),
    });
    const buffers: GPUVertexBufferLayout[] = [
      {
        arrayStride: 40,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'float32x3' },
          { shaderLocation: 2, offset: 24, format: 'float32x4' },
        ],
      },
    ];
    const image = device.createRenderPipeline({
      label: 'models',
      layout: 'auto',
      vertex: { module, entryPoint: 'vertexMain', buffers },
      fragment: {
        module,
        entryPoint: 'fragmentMain',
        targets: [{ format: DISTANCE_FORMAT }, { format: COLOR_FORMAT }, { format: NORMAL_FORMAT }],
      },
      primitive: { cullMode: 'back' },
      depthStencil: { format: DEPTH_FORMAT, depthCompare: 'less', depthWriteEnabled: true },
    });
    const shadow = device.createRenderPipeline({
      label: 'model shadows',
      layout: 'auto',
      vertex: { module, entryPoint: 'shadowMain', buffers },
      depthStencil: {
        format: DEPTH_FORMAT,
        depthCompare: 'less',
        depthWriteEnabled: true,
        depthBias: 1,
        depthBiasSlopeScale: 2,
      },
    });
    const bodies = this.#simulation.colliders.bodies.bodyBuffer;
    const bind = (pipeline: GPURenderPipeline, withShadow: boolean) =>
      device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.#frameBuffer } },
          { binding: 1, resource: { buffer: this.#instanceBuffer } },
          { binding: 2, resource: { buffer: bodies } },
          ...(withShadow ? [{ binding: 3, resource: { buffer: this.shadowBuffer } }] : []),
        ],
      });
    return {
      image,
      shadow,
      imageBindings: bind(image, false),
      shadowBindings: bind(shadow, true),
    };
  }
}
