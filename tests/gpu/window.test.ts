import type { BoxCollider, WaterOptions } from 'webgpu-water-physics';
import { afterEach, describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/math/vec3';
import type { Collider } from '../../src/simulation/collider';
import type { SolidsLayerOptions } from '../../src/water';
import { createTank, type Tank } from './coupled-harness';
import { device } from './harness';

const LEVEL = 0.6;
const LAND = 0.9;
/** Dry land where x is above 2, and two heaps on it. */
const ground = (x: number) => (x > 2 ? LAND : 0.1);
const HEAPS = [4, 9] as const;
const heapAt =
  (middle: number) =>
  (x: number, z: number): number =>
    LAND + Math.max(0.5 - Math.hypot(x - middle, z) * 0.5, 0);

const water: WaterOptions = {
  tank: { width: 6, height: 2, depth: 6 },
  detailArea: { width: 5, depth: 4 },
  endless: true,
  fill: LEVEL / 2,
  particles: 12_000,
  seabed: { width: 30, depth: 20, height: ground },
};

const solids: SolidsLayerOptions = {
  world: { width: 30, depth: 20 },
  ground: (x) => ({ height: ground(x) }),
  fill: HEAPS.map((x) => ({
    height: heapAt(x),
    base: LAND,
    area: { min: [x - 1.1, -1.1], max: [x + 1.1, 1.1] },
  })),
  maxFill: 0.05,
};

describe.skipIf(!device)('a window onto a large world', () => {
  let tank: Tank;
  afterEach(() => tank.destroy());

  async function travel(from: number, to: number, z = 0): Promise<void> {
    const steps = Math.ceil(Math.abs(to - from) / 0.2);
    for (let i = 1; i <= steps; i++) {
      tank.water.detailCenter = [from + ((to - from) * i) / steps, z];
      await tank.run(1 / 60);
    }
  }

  const byX = (positions: readonly Vec3[], middle: number) =>
    positions.filter(([x]) => Math.abs(x - middle) < 2.4);
  const top = (positions: readonly Vec3[]) => {
    const heights = positions.map(([, y]) => y).sort((a, b) => a - b);
    return heights[Math.floor(heights.length * 0.98)]!;
  };

  it('leaves heaps as they are when it passes over them', async () => {
    tank = await createTank(water, solids);
    const before = await tank.grainWorldPositions();
    await tank.run(0.3);
    await travel(0, 9);
    await tank.run(0.5);
    await travel(9, 0);
    const after = await tank.grainWorldPositions();
    expect(after.length).toBe(before.length);
    for (const heap of HEAPS) {
      const [old, now] = [byX(before, heap), byX(after, heap)];
      expect(now.length).toBe(old.length);
      expect(Math.abs(top(now) - top(old))).toBeLessThan(0.06);
    }
  });

  it('remembers what was pushed away', async () => {
    const plow: Collider = {
      shape: 'box',
      position: [HEAPS[1] - 1.5, LAND + 0.3, 0],
      size: [0.3, 0.6, 2],
    };
    tank = await createTank(water, { ...solids, colliders: [plow] });
    await travel(0, 9);
    for (let i = 0; i < 90; i++) {
      plow.position = [HEAPS[1] - 1.5 + i * 0.015, LAND + 0.3, 0];
      await tank.run(1 / 60);
    }
    await tank.run(0.5);
    const pushed = top(byX(await tank.grainWorldPositions(), 9));
    expect(pushed).toBeLessThan(top(byX(await tank.grainWorldPositions(), 4)));
    const middle = async () => {
      const heap = byX(await tank.grainWorldPositions(), 9);
      return heap.reduce((sum, [x]) => sum + x, 0) / heap.length;
    };
    const moved = await middle();
    expect(moved).toBeGreaterThan(9.1);
    await travel(9, 0);
    await travel(0, 9);
    expect(await middle()).toBeCloseTo(moved, 1);
  });

  it('keeps the sea off the land', async () => {
    tank = await createTank(water, solids);
    await tank.run(0.5);
    await travel(0, 3);
    await tank.run(1);
    const wet = await tank.waterWorldPositions();
    const ashore = wet.filter(([x, y]) => x > 2.3 && y > 0);
    expect(ashore.length / wet.length).toBeLessThan(0.01);
    const sea = wet.filter(([x, y]) => x < 1.5 && y > 0);
    expect(top(sea)).toBeGreaterThan(LEVEL - 0.12);
    expect(top(sea)).toBeLessThan(LEVEL + 0.12);
  });

  it('knows what a boat far from the start carries', async () => {
    const boat: BoxCollider = {
      shape: 'box',
      position: [-7, LEVEL, 0],
      size: [2, 0.8, 1.6],
      hollow: true,
    };
    const load = { min: [-7.4, 0.5, -0.4], max: [-6.6, 0.8, 0.4] } as const;
    tank = await createTank(
      { ...water, colliders: [boat] },
      { ...solids, fill: [load], ground: () => ({ height: 0.1 }) },
    );
    // Held in place until the window is there, since its load does not move before that either.
    await travel(0, -7);
    boat.density = 250;
    await tank.run(2.5);
    const grains = await tank.grainWorldPositions();
    const [x, y] = boat.position;
    const aboard = grains.filter((p) => Math.abs(p[0] - x) < 1 && p[1] > y - 0.45);
    expect(aboard.length / grains.length).toBeGreaterThan(0.95);
  });
});
