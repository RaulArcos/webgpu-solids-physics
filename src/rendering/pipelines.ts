/** Small helpers for the patterns every render pass repeats. */

export interface PassPipelineOptions {
  readonly label: string;
  /** WGSL modules, joined in order. */
  readonly code: readonly string[];
  readonly targets: readonly GPUColorTargetState[];
  /** What `draw` covers: one triangle over the whole target, or one quad per instance. */
  readonly geometry: 'fullscreen' | 'quads';
  readonly depthFormat?: GPUTextureFormat;
  readonly constants?: Record<string, number>;
  /** Defaults to `fragmentMain`. */
  readonly fragment?: string;
}

/** Quads name their vertex stage `vertexMain`. */
export function createPassPipeline(
  device: GPUDevice,
  options: PassPipelineOptions,
): GPURenderPipeline {
  const { label, geometry, depthFormat, constants } = options;
  const module = device.createShaderModule({ label, code: options.code.join('\n') });
  return device.createRenderPipeline({
    label,
    layout: 'auto',
    vertex: {
      module,
      entryPoint: geometry === 'quads' ? 'vertexMain' : 'fullscreenVertex',
      ...(constants && geometry === 'quads' && { constants }),
    },
    fragment: {
      module,
      entryPoint: options.fragment ?? 'fragmentMain',
      targets: [...options.targets],
      ...(constants && { constants }),
    },
    primitive: { topology: geometry === 'quads' ? 'triangle-strip' : 'triangle-list' },
    ...(depthFormat && {
      depthStencil: { format: depthFormat, depthCompare: 'less', depthWriteEnabled: true },
    }),
  });
}

/** Binds `resources` to group 0 in order. Null leaves out a binding that the shader does not use. */
export function bindResources(
  device: GPUDevice,
  pipeline: GPURenderPipeline,
  resources: readonly (GPUBindingResource | null)[],
): GPUBindGroup {
  return device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: resources.flatMap((resource, binding) => (resource ? [{ binding, resource }] : [])),
  });
}

export interface DrawOptions {
  readonly pipeline: GPURenderPipeline;
  readonly bindings: GPUBindGroup;
  readonly targets: readonly GPUTextureView[];
  readonly depth?: GPUTextureView;
  /** Draw arguments of the quads, or omit for a fullscreen pass. */
  readonly quads?: GPUBuffer;
  readonly timing?: Pick<GPURenderPassDescriptor, 'timestampWrites'>;
}

/** Records one render pass that clears its targets and makes a single draw call. */
export function drawPass(encoder: GPUCommandEncoder, options: DrawOptions): void {
  const { pipeline, bindings, targets, depth, quads, timing } = options;
  const pass = encoder.beginRenderPass({
    label: pipeline.label,
    colorAttachments: targets.map((view) => ({ view, loadOp: 'clear', storeOp: 'store' })),
    ...timing,
    ...(depth && {
      depthStencilAttachment: {
        view: depth,
        depthClearValue: 1,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
      },
    }),
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindings);
  if (quads === undefined) pass.draw(3);
  else pass.drawIndirect(quads, 0);
  pass.end();
}

/** Textures that are created and destroyed together. */
export class TextureSet {
  readonly #textures: GPUTexture[] = [];

  constructor(
    readonly device: GPUDevice,
    readonly width: number,
    readonly height: number,
  ) {}

  /** `downscale` divides the size of the set. */
  createView(label: string, format: GPUTextureFormat, downscale = 1): GPUTextureView {
    const texture = this.device.createTexture({
      label,
      format,
      size: [Math.ceil(this.width / downscale), Math.ceil(this.height / downscale)],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.#textures.push(texture);
    return texture.createView();
  }

  destroy(): void {
    for (const texture of this.#textures) texture.destroy();
  }
}
