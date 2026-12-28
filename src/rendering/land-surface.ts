import { defineStruct, StructArray } from '../gpu/struct';
import type { GranularSimulation } from '../simulation/granular-simulation';
import { BLOCK_SIZE, LandLayout, materialWgsl } from '../simulation/layouts';
import type { LivingLand } from '../simulation/living-land';
import landWgsl from '../simulation/shaders/land.wgsl?raw';
import { FrameLayout } from './layouts';
import type { CameraFrame } from './orbit-camera';
import grainWgsl from './shaders/grain.wgsl?raw';
import grainLookWgsl from './shaders/grain-look.wgsl?raw';
import landSurfaceWgsl from './shaders/land-surface.wgsl?raw';

const RingLayout = defineStruct('Ring', {
  /** In cells of the world: the first corner, and the distance between two. */
  corner: 'vec2f',
  spacing: 'f32',
  /** Corners along x. */
  across: 'u32',
  /** Corners from the middle to each side, or 0 for the bedrock. */
  half: 'f32',
});
const MAX_RINGS = 9;
/** Corners from the middle of a ring to each side. A multiple of 4. */
const HALF = 80;
const ACROSS = 2 * HALF + 1;

interface Part {
  readonly first: number;
  readonly count: number;
}

/** Draws living ground, however large it is. */
export class LandSurface {
  readonly #device: GPUDevice;
  readonly #simulation: GranularSimulation;
  readonly #land: LivingLand;
  readonly #rings = new StructArray(RingLayout, MAX_RINGS);
  readonly #ringCount: number;
  readonly #ringBuffer: GPUBuffer;
  readonly #indices: GPUBuffer;
  /** The whole grid, then with a hole for the ring inside, which is off by 0 or 1 along x and z. */
  readonly #parts: readonly Part[];
  readonly #bed: Part;
  readonly #holes: number[] = [];
  readonly #pipeline: GPURenderPipeline;
  readonly #bindings: GPUBindGroup;

  constructor(
    simulation: GranularSimulation,
    land: LivingLand,
    frameBuffer: GPUBuffer,
    formats: { readonly targets: readonly GPUTextureFormat[]; readonly depth: GPUTextureFormat },
  ) {
    const { device, config } = simulation;
    this.#device = device;
    this.#simulation = simulation;
    this.#land = land;
    const { worldSize, gridSize } = config;
    // Until it reaches from one end of the world to the other.
    const reach = (2 * Math.max(worldSize[0], worldSize[2])) / HALF;
    this.#ringCount = Math.min(Math.ceil(Math.log2(reach)) + 1, MAX_RINGS - 1);

    const { UNIFORM, COPY_DST, INDEX } = GPUBufferUsage;
    this.#ringBuffer = device.createBuffer({
      label: 'land rings',
      size: this.#rings.data.byteLength,
      usage: UNIFORM | COPY_DST,
    });
    const indices: number[] = [];
    const addGrid = (columns: number, rows: number, isHole: (x: number, z: number) => boolean) => {
      const first = indices.length;
      for (let z = 0; z < rows - 1; z++) {
        for (let x = 0; x < columns - 1; x++) {
          if (isHole(x, z)) continue;
          const [a, b] = [z * columns + x, (z + 1) * columns + x];
          indices.push(a, b, a + 1, a + 1, b, b + 1);
        }
      }
      return { first, count: indices.length - first };
    };
    const inHole = (at: number, off: number) => at >= HALF / 2 + off && at < HALF * 1.5 + off;
    this.#parts = [
      addGrid(ACROSS, ACROSS, () => false),
      ...[0, 1, 2, 3].map((i) =>
        addGrid(ACROSS, ACROSS, (x, z) => inHole(x, i & 1) && inHole(z, i >> 1)),
      ),
    ];
    this.#bed = addGrid(gridSize[0], gridSize[2], () => false);
    const data = new Uint32Array(indices);
    this.#indices = device.createBuffer({
      label: 'land triangles',
      size: data.byteLength,
      usage: INDEX | COPY_DST,
    });
    device.queue.writeBuffer(this.#indices, 0, data);

    const module = device.createShaderModule({
      label: 'land surface',
      code: [
        FrameLayout.wgsl,
        RingLayout.wgsl,
        `const BLOCK_SIZE = ${BLOCK_SIZE}u;`,
        LandLayout.wgsl,
        materialWgsl,
        landWgsl,
        grainWgsl,
        grainLookWgsl,
        landSurfaceWgsl,
      ].join('\n'),
    });
    this.#pipeline = device.createRenderPipeline({
      label: 'land surface',
      layout: 'auto',
      vertex: { module, entryPoint: 'vertexMain' },
      fragment: {
        module,
        entryPoint: 'fragmentMain',
        targets: formats.targets.map((format) => ({ format })),
      },
      depthStencil: { format: formats.depth, depthCompare: 'less', depthWriteEnabled: true },
    });
    this.#bindings = device.createBindGroup({
      layout: this.#pipeline.getBindGroupLayout(0),
      entries: [
        frameBuffer,
        land.settings,
        simulation.materialBuffer,
        this.#ringBuffer,
        land.columns,
      ].map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
  }

  /** Call before the render pass that `draw` is in. */
  place({ position, forward }: CameraFrame): void {
    const { config, origin } = this.#simulation;
    const { cellSize, tankOrigin } = config;
    // Finest where the camera looks, but not so far away that the ground below it gets coarse.
    const above = position[1] - tankOrigin[1] - this.#land.options.seaLevel;
    const ahead = Math.min(
      forward[1] < -0.05 ? above / -forward[1] : Infinity,
      HALF * cellSize * 0.7,
    );
    const middle = [0, 2].map(
      (axis) => (position[axis]! + forward[axis]! * ahead - tankOrigin[axis]!) / cellSize,
    );
    let inner: readonly number[] = [];
    for (let i = 0; i < this.#ringCount; i++) {
      const spacing = 2 ** i;
      const center = middle.map((at) => Math.floor(at / (2 * spacing)) * 2 * spacing);
      const off = inner.map((at, axis) => (at - center[axis]!) / spacing);
      this.#holes[i] = i === 0 ? 0 : 1 + off[0]! + 2 * off[1]!;
      inner = center;
      this.#rings.set(i, {
        corner: center.map((at) => at - HALF * spacing),
        spacing,
        across: ACROSS,
        half: HALF,
      });
    }
    this.#rings.set(MAX_RINGS - 1, {
      corner: [origin[0] + 0.5, origin[2] + 0.5],
      spacing: 1,
      across: config.gridSize[0],
      half: 0,
    });
    this.#device.queue.writeBuffer(this.#ringBuffer, 0, this.#rings.data);
  }

  draw(pass: GPURenderPassEncoder): void {
    pass.setPipeline(this.#pipeline);
    pass.setBindGroup(0, this.#bindings);
    pass.setIndexBuffer(this.#indices, 'uint32');
    const draw = ({ first, count }: Part, ring: number) =>
      pass.drawIndexed(count, 1, first, 0, ring);
    for (let i = 0; i < this.#ringCount; i++) draw(this.#parts[this.#holes[i]!]!, i);
    draw(this.#bed, MAX_RINGS - 1);
  }

  destroy(): void {
    this.#ringBuffer.destroy();
    this.#indices.destroy();
  }
}
