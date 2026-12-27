import { Bindings, Pipeline } from '../gpu/pipeline';
import { SimulationParams } from './layouts';

/** Every solver shader uses this workgroup size, except for those that run once. */
const WORKGROUP_SIZE = 64;

/** One compute shader with everything it reads and writes. */
export interface Stage {
  readonly pipeline: Pipeline<GPUComputePipeline>;
  readonly bindings: Bindings;
}

/** `resources` go to group 0 in order. `SimulationParams` is available in every stage. */
export function createStage(
  device: GPUDevice,
  label: string,
  modules: readonly string[],
  resources: readonly (GPUBuffer | GPUTextureView)[],
  constants?: Record<string, number>,
): Stage {
  const module = device.createShaderModule({
    label,
    code: [SimulationParams.wgsl, ...modules].join('\n'),
  });
  const descriptor = {
    label,
    layout: 'auto',
    compute: { module, ...(constants && { constants }) },
  } as const;
  const pipeline = new Pipeline(
    device,
    label,
    () => device.createComputePipeline(descriptor),
    () => device.createComputePipelineAsync(descriptor),
  );
  const bindings = new Bindings(() =>
    device.createBindGroup({
      label,
      layout: pipeline.handle.getBindGroupLayout(0),
      entries: resources.map((resource, binding) => ({
        binding,
        resource: 'mapAsync' in resource ? { buffer: resource } : resource,
      })),
    }),
  );
  return { pipeline, bindings };
}

/** Runs a stage for `items` particles or cells, or a single workgroup without it. */
export function runStage(pass: GPUComputePassEncoder, stage: Stage, items = 1): void {
  runWorkgroups(pass, stage, Math.ceil(items / WORKGROUP_SIZE));
}

export function runWorkgroups(pass: GPUComputePassEncoder, stage: Stage, count: number): void {
  pass.setPipeline(stage.pipeline.handle);
  pass.setBindGroup(0, stage.bindings.handle);
  pass.dispatchWorkgroups(count);
}

/** Runs as many workgroups as the shaders wrote into `sizes`. */
export function runIndirect(
  pass: GPUComputePassEncoder,
  stage: Stage,
  sizes: GPUBuffer,
  offset: number,
): void {
  pass.setPipeline(stage.pipeline.handle);
  pass.setBindGroup(0, stage.bindings.handle);
  pass.dispatchWorkgroupsIndirect(sizes, offset);
}
