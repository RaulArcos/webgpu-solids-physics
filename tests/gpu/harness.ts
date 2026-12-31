import { create, globals } from 'webgpu';
import { createRandom } from '../../src/math/random';
import type { Vec3 } from '../../src/math/vec3';
import type { Collider } from '../../src/simulation/collider';
import { createSimulationConfig, type SimulationOptions } from '../../src/simulation/config';
import { GranularSimulation, type SolverOptions } from '../../src/simulation/granular-simulation';
import { particleFormat, particleWord } from '../../src/simulation/layouts';
import {
  resolveMaterial,
  type MaterialName,
  type MaterialOptions,
} from '../../src/simulation/material';
import {
  groundBelow,
  type Ground,
  restingStrain,
  seedLayers,
  toLayer,
  type Fill,
  type Focus,
} from '../../src/simulation/seeding';

Object.assign(globalThis, globals);

/**
 * Runs the real shaders through Dawn, the WebGPU implementation used by Chrome.
 * The instance has to stay referenced: devices crash once it is garbage collected.
 */
export const dawn = create([]);

async function requestTestDevice(): Promise<GPUDevice | null> {
  const adapter = await dawn.requestAdapter({ powerPreference: 'high-performance' });
  return (await adapter?.requestDevice()) ?? null;
}

/** Null on machines without a GPU, such as most CI runners. */
export const device = await requestTestDevice();

/** Dawn only prints these, but a shader that does not compile should fail the test. */
const gpuErrors: string[] = [];
device?.addEventListener('uncapturederror', ({ error }) => gpuErrors.push(error.message));

export interface ParticleSnapshot {
  /** World positions in metres. */
  readonly positions: [number, number, number][];
  /** m/s */
  readonly speeds: number[];
  /** 1 is material at rest. */
  readonly relativeDensity: number[];
  readonly wetness: number[];
}

export interface TestOptions
  extends Partial<SimulationOptions>, Partial<Omit<SolverOptions, 'materials' | 'ground'>> {
  readonly materials?: readonly (MaterialName | MaterialOptions)[];
  /** `material` is an index into `materials`. */
  readonly fill?: readonly (Fill & { readonly index?: number })[];
  readonly focus?: Focus;
  /** Solid ground in any shape, instead of `focus`. */
  readonly ground?: Ground;
}

export const GRAVITY: Vec3 = [0, -9.81, 0];

export function createSimulation(options: TestOptions = {}): GranularSimulation {
  if (!device) throw new Error('No GPU available');
  const { materials: names = ['sand'], fill = [], focus, ground: firm, ...rest } = options;
  const config = createSimulationConfig({
    tank: { width: 1, height: 0.5, depth: 0.5 },
    cells: 30_000,
    gravity: GRAVITY,
    maxFill: 0.8,
    ...rest,
  });
  const materials = names.map(resolveMaterial);
  const layers = fill.map((part) => toLayer(part, part.index ?? 0, config.tank));
  const ground = firm ?? (focus && groundBelow(layers, focus));
  const simulation = new GranularSimulation(device, config, { ...rest, materials, ground });
  simulation.setGravity(options.gravity ?? GRAVITY);
  const seeds = seedLayers(layers, config.particleSpacing, createRandom(1), ground);
  const strain = restingStrain(seeds, materials, config, options.gravity ?? GRAVITY);
  simulation.addSeeds(seeds, strain);
  refills.set(simulation, () => simulation.addSeeds(seeds, strain));
  return simulation;
}

const refills = new WeakMap<GranularSimulation, () => void>();

/** Starts again with everything where it was, in the same steps as a tank on a page. */
export function restart(simulation: GranularSimulation, colliders: readonly Collider[]): void {
  simulation.clear();
  simulation.colliders.reset();
  refills.get(simulation)?.();
  simulation.setColliders(colliders, 0);
}

/** Advances in short submissions, like frames do. */
export async function run(simulation: GranularSimulation, seconds: number): Promise<void> {
  const steps = Math.round(seconds / simulation.config.timeStep);
  for (let done = 0; done < steps; done += 16) {
    const encoder = simulation.device.createCommandEncoder();
    simulation.step(encoder, Math.min(16, steps - done));
    simulation.device.queue.submit([encoder.finish()]);
  }
  await simulation.device.queue.onSubmittedWorkDone();
}

export async function readParticles(simulation: GranularSimulation): Promise<ParticleSnapshot> {
  const { particleCount, particleBuffer, config, packed } = simulation;
  const format = particleFormat(packed);
  const data = await readBuffer(simulation.device, particleBuffer, particleBuffer.size);
  const words = new Uint32Array(data.buffer);

  const { offsets } = format;
  const { tankOrigin, cellSize, timeStep } = config;
  const snapshot: ParticleSnapshot = {
    positions: [],
    speeds: [],
    relativeDensity: [],
    wetness: [],
  };
  for (let i = 0; i < particleCount; i++) {
    const wordOf = (word: number) => particleWord(format, config.maxParticles, i, word);
    const world = (axis: 0 | 1 | 2) => data[wordOf(axis)]! * cellSize + tankOrigin[axis];
    snapshot.positions.push([world(0), world(1), world(2)]);
    const v = wordOf(offsets.velocity);
    const speed = Math.hypot(data[v]!, data[v + 1]!, data[v + 2]!);
    snapshot.speeds.push((speed * cellSize) / timeStep);
    snapshot.relativeDensity.push(
      packed ? fromHalf(words[wordOf(offsets.density)]! >>> 16) : data[wordOf(offsets.density)]!,
    );
    snapshot.wetness.push(data[wordOf(offsets.wetness)]!);
  }
  return snapshot;
}

/** Number of blocks that are asleep, on the border and awake. */
export async function readBlockStates(simulation: GranularSimulation): Promise<number[]> {
  const { blockStates } = simulation;
  const data = await readBuffer(simulation.device, blockStates, blockStates.size);
  const counts = [0, 0, 0];
  for (const state of new Uint32Array(data.buffer)) counts[state]!++;
  return counts;
}

export async function readBuffer(
  device: GPUDevice,
  buffer: GPUBuffer,
  size: number,
): Promise<Float32Array<ArrayBuffer>> {
  const staging = device.createBuffer({
    size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffer, 0, staging, 0, size);
  device.queue.submit([encoder.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  if (gpuErrors.length > 0) throw new Error(gpuErrors[0]);
  const data = new Float32Array(staging.getMappedRange().slice(0));
  staging.destroy();
  return data;
}

function fromHalf(bits: number): number {
  const exponent = (bits >> 10) & 31;
  const fraction = bits & 1023;
  const size = exponent === 0 ? fraction * 2 ** -24 : (1 + fraction / 1024) * 2 ** (exponent - 15);
  return bits & 0x8000 ? -size : size;
}

/** Waits until loose colliders have their current pose. With a short `wait`, some come later. */
export async function syncColliders(simulation: GranularSimulation, wait = 20): Promise<void> {
  const encoder = simulation.device.createCommandEncoder();
  simulation.colliders.recordRead(encoder);
  simulation.device.queue.submit([encoder.finish()]);
  simulation.colliders.finishRead(0);
  await simulation.device.queue.onSubmittedWorkDone();
  await new Promise((resolve) => setTimeout(resolve, wait));
}

export const mean = (values: readonly number[]) =>
  values.reduce((sum, v) => sum + v, 0) / values.length;

/** Height of the pile above each of `bins` slices along x: the 98th percentile of its particles. */
export function profile(positions: readonly Vec3[], low: number, high: number, bins: number) {
  const slices: number[][] = Array.from({ length: bins }, () => []);
  for (const [x, y] of positions) {
    const bin = Math.floor(((x - low) / (high - low)) * bins);
    slices[bin]?.push(y);
  }
  return slices.map((ys) => ys.sort((a, b) => a - b)[Math.floor(ys.length * 0.98)] ?? 0);
}
