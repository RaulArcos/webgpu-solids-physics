import type { BoxCollider as WaterBox } from 'webgpu-water-physics';
import { describe, expect, it } from 'vitest';
import type { Body, Collider } from '../../src/index';
import { createTank } from './coupled-harness';
import { device } from './harness';

const tank = { width: 1.6, height: 0.8, depth: 0.8 };
const sea = [{ min: [-0.8, 0, -0.4], max: [0.8, 0.3, 0.4] }] as const;
const particles = 30_000;

const createBarge = (options: Partial<WaterBox> = {}): WaterBox => ({
  shape: 'box',
  position: [0, 0.33, 0],
  size: [0.7, 0.26, 0.5],
  density: 350,
  hollow: true,
  visible: false,
  ...options,
});

describe.skipIf(!device)('solids that both engines share', () => {
  it('a barge holds what falls into it and settles deeper', { timeout: 90_000 }, async () => {
    const load = async (firmness: number | undefined, height: number) => {
      const barge = createBarge();
      const running = await createTank(
        { tank, particles, fill: sea, colliders: [barge] },
        {
          fill: [{ min: [-0.15, 0.5, -0.1], max: [0.15, 0.5 + height, 0.1] }],
          maxFill: 0.2,
          performance: { firmness },
        },
      );
      await running.run(2.5);
      // The barge still bobs up and down by a few centimetres.
      let y = 0;
      for (let i = 0; i < 6; i++) {
        await running.run(0.25);
        y += barge.position[1] / 6;
      }
      const grains = await running.grainPositions();
      const weight = -(running.layer.loadOn(barge)?.force[1] ?? 0);
      running.destroy();
      const [x, middle, z] = barge.position;
      const inside = grains.filter(
        (at) => Math.abs(at[0] - x) < 0.35 && Math.abs(at[2] - z) < 0.25 && at[1] > middle - 0.1,
      );
      return { y, weight, held: inside.length / Math.max(grains.length, 1) };
    };
    const empty = await load(undefined, 0);
    const loaded = await load(undefined, 0.12);
    const inSmallSteps = await load(3, 0.12);
    // 0.0072 m³ of sand on 0.35 m² is about 3 cm.
    for (const { y, weight, held } of [loaded, inSmallSteps]) {
      expect(held).toBeGreaterThan(0.9);
      expect(empty.y - y).toBeGreaterThan(0.015);
      expect(empty.y - y).toBeLessThan(0.055);
      // At about 1600 kg/m³.
      expect(weight).toBeGreaterThan(85);
      expect(weight).toBeLessThan(140);
    }
  });

  it('know where they are in the next picture, before their position is back', async () => {
    const body: Body = { position: [-0.5, 0.65, 0] };
    const crate: Collider = {
      shape: 'box',
      body,
      position: [0, 0, 0],
      size: [0.12, 0.12, 0.12],
      density: 900,
    };
    const ball: WaterBox = createBarge({
      position: [0.4, 0.65, 0],
      size: [0.12, 0.12, 0.12],
      hollow: false,
      density: 900,
    });
    const running = await createTank(
      { tank, quality: 'low', fill: 0, colliders: [ball] },
      { fill: [], maxFill: 0.1, colliders: [crate] },
    );
    const { water, layer } = running;
    const heights: { late: number[]; now: number[] }[] = [];
    water.onFrame(() => {
      heights.push({
        late: [body.position[1], ball.position[1]],
        now: [layer.poseOf(body, water.pictureTime).position[1], water.poseOf(ball).position[1]],
      });
    });
    await running.run(0.28);
    // Until the last positions are back.
    await new Promise((resolve) => setTimeout(resolve, 50));
    running.destroy();
    const { late, now } = heights.at(-1)!;
    [body, ball].forEach(({ position }, which) => {
      const missing = late[which]! - position[1];
      expect(missing).toBeGreaterThan(0.02);
      expect(Math.abs(now[which]! - position[1])).toBeLessThan(0.35 * missing);
    });
  });

  it('leaves out what only the water should feel', async () => {
    const block = createBarge({ position: [0, 0.2, 0], density: undefined, hollow: false });
    const drop = async (waterOnly: boolean) => {
      const running = await createTank(
        { tank, quality: 'low', fill: 0, colliders: [{ ...block, waterOnly }] },
        { fill: [{ min: [-0.1, 0.5, -0.1], max: [0.1, 0.6, 0.1] }], maxFill: 0.2 },
      );
      await running.run(0.6);
      const grains = await running.grainPositions();
      running.destroy();
      return grains.filter(([, y]) => y < 0.15).length / grains.length;
    };
    expect(await drop(false)).toBeLessThan(0.1);
    expect(await drop(true)).toBeGreaterThan(0.8);
  });

  it('a machine drives over the bed of the tank', async () => {
    const body: Body = { position: [-0.5, 0.17, 0] };
    const track = (z: number): Collider => ({
      shape: 'track',
      position: [0, 0.07, z],
      size: [0.4, 0.14, 0.12],
      density: 1200,
      friction: 0.9,
      belt: 0.4,
      body,
    });
    const running = await createTank(
      { tank, particles, fill: [{ min: [0.4, 0, -0.4], max: [0.8, 0.2, 0.4] }] },
      {
        fill: [{ height: 0.16 }],
        maxFill: 0.3,
        performance: { firmness: 3, focus: { depth: 0.1 } },
        colliders: [track(-0.14), track(0.14)],
      },
    );
    await running.run(1.5);
    running.destroy();
    expect(body.position[0]).toBeGreaterThan(-0.2);
    expect(body.position[1]).toBeGreaterThan(0.1);
    expect(body.position[1]).toBeLessThan(0.2);
  });
});
