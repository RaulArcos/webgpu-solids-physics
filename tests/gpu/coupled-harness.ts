import { createWater, type Water, type WaterHost, type WaterOptions } from 'webgpu-water-physics';
import type { Vec3 } from '../../src/math/vec3';
import { createSolidsLayer, type SolidsLayer, type SolidsLayerOptions } from '../../src/water';
import { dawn, readBuffer } from './harness';

/** Buffers of the running engines by label, so that tests can look inside. */
type Buffers = Map<string, GPUBuffer[]>;

export interface Tank {
  readonly water: Water;
  readonly layer: SolidsLayer;
  readonly host: WaterHost;
  /** Runs whole frames, drawing included. */
  run(seconds: number): Promise<void>;
  waterPositions(): Promise<Vec3[]>;
  grainPositions(): Promise<Vec3[]>;
  /** The same in an endless sea, where neither engine counts from the corner of the tank. */
  grainWorldPositions(): Promise<Vec3[]>;
  waterWorldPositions(): Promise<Vec3[]>;
  /** The whole buffer with this label. */
  read(label: string): Promise<Float32Array>;
  destroy(): void;
}

/** Of water particles and of packed grains. Both start with the position. */
/** Both engines keep the positions of all particles first, four words for each. */
const PLACE_WORDS = 4;
const SIZE = 64;
const FRAME_SECONDS = 1 / 60;

/**
 * Runs `createWater` as a page would, on a small stand-in for the browser around it. The water starts
 * outside of soil and of what `isTaken`.
 */
export async function createTank(
  water: WaterOptions,
  solids: SolidsLayerOptions,
  isTaken: (point: Vec3) => boolean = () => false,
): Promise<Tank> {
  const buffers: Buffers = new Map();
  let texture: GPUTexture | null = null;
  let frame: ((time: number) => void) | null = null;
  const errors: Error[] = [];

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      gpu: {
        getPreferredCanvasFormat: () => 'bgra8unorm',
        requestAdapter: async (options: GPURequestAdapterOptions) => {
          const adapter = await dawn.requestAdapter(options);
          return (
            adapter && {
              limits: adapter.limits,
              features: adapter.features,
              info: adapter.info,
              requestDevice: async (descriptor: GPUDeviceDescriptor) =>
                watchBuffers(await adapter.requestDevice(descriptor), buffers),
            }
          );
        },
      },
    },
  });
  // Each tank needs its own frames when there are two.
  const useFrames = () =>
    Object.assign(globalThis, {
      requestAnimationFrame: (callback: (time: number) => void) => ((frame = callback), 1),
      cancelAnimationFrame: () => (frame = null),
    });
  useFrames();
  Object.assign(globalThis, {
    devicePixelRatio: 1,
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      constructor(readonly callback: (entries: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.callback([{ isIntersecting: true }]);
      }
      disconnect() {}
    },
  });
  const canvas = {
    width: SIZE,
    height: SIZE,
    clientWidth: SIZE,
    clientHeight: SIZE,
    style: {},
    addEventListener() {},
    getContext: () => ({
      configure({ device, format }: GPUCanvasConfiguration) {
        texture = device.createTexture({
          size: [SIZE, SIZE],
          format,
          usage: GPUTextureUsage.RENDER_ATTACHMENT,
        });
      },
      unconfigure() {},
      getCurrentTexture: () => texture,
    }),
  } as unknown as HTMLCanvasElement;

  const layer = createSolidsLayer(solids);
  let host!: WaterHost;
  let drift: readonly [number, number] = [0, 0];
  const extension = {
    attach: (given: WaterHost) => {
      host = given;
      const attached = layer.attach(given);
      const beginFrame: typeof attached.beginFrame = (encoder, frame) => {
        drift = frame.driftCells ?? drift;
        attached.beginFrame(encoder, frame);
      };
      const occupies = (x: number, y: number, z: number) =>
        attached.occupies(x, y, z) || isTaken([x, y, z]);
      return { ...attached, beginFrame, occupies };
    },
  };
  const running = await createWater(canvas, {
    realTimeFps: 1 / FRAME_SECONDS,
    ...water,
    extensions: [extension],
    onError: (error) => errors.push(error),
  });

  const positions = async (label: string, count: number): Promise<Vec3[]> => {
    const buffer = buffers.get(label)![0]!;
    const data = await readBuffer(host.device, buffer, count * PLACE_WORDS * 4);
    return Array.from({ length: count }, (_, i) => {
      const at = (axis: 0 | 1 | 2) =>
        data[i * PLACE_WORDS + axis]! * host.cellSize + host.tankOrigin[axis];
      return [at(0), at(1), at(2)] as const;
    });
  };

  let time = 0;
  return {
    water: running,
    layer,
    host,
    async run(seconds) {
      const end = running.time + seconds - 1e-6;
      while (running.time < end) {
        const next = frame;
        if (errors.length > 0) throw errors[0]!;
        if (!next) throw new Error('The water stopped');
        time += FRAME_SECONDS * 1000;
        useFrames();
        next(time);
        await host.device.queue.onSubmittedWorkDone();
      }
      if (errors.length > 0) throw errors[0]!;
    },
    waterPositions: () => positions('particles', running.particleCount),
    grainPositions: () => positions('grains', layer.particleCount),
    grainWorldPositions: async () => {
      const { width = 0, depth = 0 } = solids.world ?? {};
      const { cellSize, gridSize, tankOrigin } = host;
      const shift = ([0, 2] as const).map((axis) => {
        const grid = gridSize[axis];
        const half = (axis === 0 ? width : depth) / 2;
        return Math.ceil((tankOrigin[axis] + half) / (grid * cellSize)) * grid * cellSize;
      });
      const grains = await positions('grains', layer.particleCount);
      return grains.map(([x, y, z]) => [x - shift[0]!, y, z - shift[1]!]);
    },
    waterWorldPositions: async () => {
      const drops = await positions('particles', running.particleCount);
      const { cellSize } = host;
      return drops.map(([x, y, z]) => [x + drift[0] * cellSize, y, z + drift[1] * cellSize]);
    },
    read: (label) => {
      const buffer = buffers.get(label)![0]!;
      return readBuffer(host.device, buffer, buffer.size);
    },
    destroy: () => running.destroy(),
  };
}

function watchBuffers(device: GPUDevice, buffers: Buffers): GPUDevice {
  const create = device.createBuffer.bind(device);
  device.createBuffer = (descriptor) => {
    const buffer = create(descriptor);
    const label = descriptor.label ?? '';
    buffers.set(label, [...(buffers.get(label) ?? []), buffer]);
    return buffer;
  };
  return device;
}
