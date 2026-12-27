import type { SphereCollider, WaterOptions } from 'webgpu-water-physics';
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/math/vec3';
import type { SolidsLayerOptions } from '../../src/water';
import { createTank } from './coupled-harness';
import { device, mean } from './harness';

const tank = { width: 0.8, height: 0.5, depth: 0.4 };
const pool = [{ min: [-0.4, 0, -0.2], max: [0.4, 0.3, 0.2] }] as const;
const particles = 15_000;

const level = (positions: readonly Vec3[]) => {
  const heights = positions.map(([, y]) => y).sort((a, b) => a - b);
  return heights[Math.floor(heights.length * 0.97)]!;
};

async function pour(solids: SolidsLayerOptions, seconds: number) {
  const running = await createTank({ tank, particles, fill: pool }, { maxFill: 0.3, ...solids });
  await running.run(seconds);
  const result = {
    water: await running.waterPositions(),
    grains: await running.grainPositions(),
  };
  running.destroy();
  return result;
}

describe.skipIf(!device)('solids in water', () => {
  it('start without water inside the bed, and let it in slowly', async () => {
    const { water, grains } = await pour({ fill: [{ height: 0.1 }] }, 1.5);
    const deep = water.filter(([, y]) => y < 0.07).length;
    expect(deep / water.length).toBeLessThan(0.05);
    expect(level(grains)).toBeCloseTo(0.09, 1);
    // Water is still on top of the bed and not lost in it.
    expect(level(water)).toBeGreaterThan(0.23);
  });

  it('sink, and lift the water', async () => {
    const empty = await pour({ fill: [] }, 2.5);
    const box = { min: [-0.15, 0.32, -0.15], max: [0.15, 0.45, 0.15] } as const;
    const { water, grains } = await pour({ fill: [box] }, 2.5);
    expect(mean(grains.map(([, y]) => y))).toBeLessThan(0.1);
    // 0.0117 m³ of sand with 60% grain in it, over 0.32 m² of water.
    expect(level(water) - level(empty.water)).toBeGreaterThan(0.01);
    expect(level(water) - level(empty.water)).toBeLessThan(0.05);
    for (const [x, y, z] of water) expect(Number.isFinite(x + y + z)).toBe(true);
  });

  it('fall more slowly than in air', async () => {
    const box = { min: [-0.1, 0.18, -0.1], max: [0.1, 0.26, 0.1] } as const;
    const fall = async (fill: WaterOptions['fill']) => {
      const running = await createTank(
        { tank, quality: 'low', fill },
        { fill: [box], maxFill: 0.3 },
      );
      await running.run(0.12);
      const height = mean((await running.grainPositions()).map(([, y]) => y));
      running.destroy();
      return 0.22 - height;
    };
    const quick = await fall(0);
    expect(await fall(pool)).toBeLessThan(quick * 0.75);
  });

  it('are carried away by water that runs over them', async () => {
    const wall = (x: number) => Math.max(0.24 - Math.abs(x) * 0.6, 0.04);
    const run = async (material: string) => {
      const running = await createTank(
        {
          tank: { width: 1.4, height: 0.5, depth: 0.25 },
          particles: 12_000,
          fill: [{ min: [-0.7, 0, -0.125], max: [-0.05, 0.36, 0.125] }],
        },
        { fill: [{ material, height: wall }], maxFill: 0.4 },
      );
      const downstream = async () =>
        (await running.grainPositions()).filter(([x]) => x > 0.2).length;
      const before = await downstream();
      await running.run(2);
      const moved = (await downstream()) - before;
      running.destroy();
      return moved;
    };
    const sand = await run('sand');
    expect(sand).toBeGreaterThan(100);
    expect(await run('clay')).toBeLessThan(sand * 0.7);
  });

  it('share floating solids with the water', async () => {
    const ball: SphereCollider = {
      shape: 'sphere',
      position: [0, 0.3, 0],
      radius: 0.07,
      density: 2500,
    };
    const running = await createTank(
      { tank, particles, fill: pool, colliders: [ball] },
      { fill: [{ height: 0.12 }], maxFill: 0.3 },
    );
    await running.run(1.5);
    running.destroy();
    // It sinks through the water and then lies on the sand.
    expect(ball.position[1]).toBeGreaterThan(0.12);
    expect(ball.position[1]).toBeLessThan(0.21);
  });

  it('start again together with the water', async () => {
    const running = await createTank(
      { tank, particles, fill: pool },
      { fill: [{ min: [-0.2, 0, -0.2], max: [0, 0.2, 0.2] }], maxFill: 0.3 },
    );
    const before = level(await running.grainPositions());
    await running.run(0.8);
    expect(level(await running.grainPositions())).toBeLessThan(before - 0.01);
    running.water.reset();
    expect(level(await running.grainPositions())).toBeCloseTo(before, 2);
    running.destroy();
  });
});
