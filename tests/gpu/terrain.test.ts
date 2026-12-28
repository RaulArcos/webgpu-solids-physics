import type { WaterOptions } from 'webgpu-water-physics';
import { afterEach, describe, expect, it } from 'vitest';
import type { Collider } from '../../src/simulation/collider';
import type { SolidsLayerOptions } from '../../src/water';
import { createTank, type Tank } from './coupled-harness';
import { device } from './harness';

const LEVEL = 1.4;
const LAND = 1.9;
const COAST = -4;
const WORLD = { width: 44, depth: 24 };
/** Land where x is above -4, with a beach. */
const surface = (x: number) => Math.min(Math.max(x - COAST + 1, 0.2), LAND);

const water: WaterOptions = {
  tank: { width: 12, height: 3, depth: 10 },
  detailArea: { width: 9, depth: 8, center: [4, 0] },
  endless: true,
  fill: LEVEL / 3,
  particles: 42_000,
  seabed: { ...WORLD, height: surface },
};

const solids: SolidsLayerOptions = {
  world: WORLD,
  material: 'dirt',
  terrain: {
    at: (x) => ({ height: surface(x), bed: surface(x) - 1.1 }),
    seaLevel: LEVEL,
    depth: 1.1,
    reach: 2.2,
  },
  dryingTime: Infinity,
  performance: { preset: 'balanced', firmness: 2.5, stepHeight: 'tank' },
};

const LOOSE = 0x10000;
const WET = 0x20000;
const CHANGED = 0x80000;

describe.skipIf(!device)('ground that can be dug everywhere', () => {
  let tank: Tank;
  afterEach(() => tank.destroy());

  /** The columns of the world, in metres. */
  async function readLand() {
    const data = await tank.read('land');
    const words = new Uint32Array(data.buffer, data.byteOffset, data.length);
    const { cellSize, gridSize, tankOrigin } = tank.host;
    const before = (axis: 0 | 2, length: number) => {
      const grid = gridSize[axis] * cellSize;
      return tankOrigin[axis] - Math.ceil((tankOrigin[axis] + length / 2) / grid) * grid;
    };
    const [originX, originZ] = [before(0, WORLD.width), before(2, WORLD.depth)];
    const cells = Math.ceil((WORLD.width / 2 - originX) / (cellSize * 4)) * 4;
    const columns = [];
    for (let i = 0; i * 3 < data.length; i++) {
      columns.push({
        x: originX + ((i % cells) + 0.5) * cellSize,
        z: originZ + (Math.floor(i / cells) + 0.5) * cellSize,
        height: data[i * 3]! * cellSize,
        state: words[i * 3 + 2]!,
      });
    }
    return columns;
  }
  type Columns = Awaited<ReturnType<typeof readLand>>;
  const near = (columns: Columns, x: number, z: number, reach: number) =>
    columns.filter((c) => Math.abs(c.x - x) < reach && Math.abs(c.z - z) < reach);
  const mean = (columns: Columns) =>
    columns.reduce((sum, { height }) => sum + height, 0) / columns.length;
  const grains = async () =>
    (await tank.grainPositions()).filter(([x]) => x > tank.host.tankOrigin[0]);

  async function travel(from: number, to: number): Promise<void> {
    const steps = Math.ceil(Math.abs(to - from) / 0.15);
    for (let i = 1; i <= steps; i++) {
      tank.water.detailCenter = [from + ((to - from) * i) / steps, 0];
      await tank.run(1 / 60);
    }
  }

  /** Drags a blade through the ground, from one place to another. */
  async function plow(blade: Collider, from: number, to: number, depth: number) {
    const steps = Math.ceil(Math.abs(to - from) / 0.02);
    for (let i = 0; i <= steps; i++) {
      blade.position = [from + ((to - from) * i) / steps, depth, 0];
      await tank.run(1 / 60);
    }
    blade.position = [0, 9, 0];
    await tank.run(0.8);
  }

  it('makes grains only around the focus, and nothing sinks', async () => {
    tank = await createTank(water, solids);
    await tank.run(1.5);
    const columns = await readLand();
    const loose = columns.filter(({ state }) => (state & LOOSE) !== 0);
    const { cellSize } = tank.host;
    expect(loose.length * cellSize ** 2).toBeGreaterThan(3.5 ** 2);
    expect(loose.length).toBeLessThan(columns.length / 8);
    // Nobody touched it, so it still has to look the way it did.
    expect(loose.filter(({ state }) => (state & CHANGED) !== 0).length).toBeLessThan(
      loose.length / 50,
    );
    const all = await grains();
    const wanted = loose.length * (1.1 / cellSize) * 4;
    expect(all.length / wanted).toBeCloseTo(1, 1);
    expect(mean(near(columns, 4, 0, 1.5))).toBeCloseTo(LAND, 2);
    const top = all.map(([, y]) => y).sort((a, b) => a - b);
    expect(top[Math.floor(top.length * 0.99)]).toBeGreaterThan(LAND - 0.08);
  });

  it('remembers what was dug, and loses nothing', async () => {
    const blade: Collider = { shape: 'box', position: [0, 9, 0], size: [0.25, 1, 1.4] };
    tank = await createTank(water, { ...solids, colliders: [blade] });
    await tank.run(0.5);
    const before = near(await readLand(), 4, 0, 3.5);
    await plow(blade, 3, 5, LAND + 0.15);
    const dug = near(await readLand(), 4, 0, 3.5);
    const trench = (columns: Columns) => mean(near(columns, 3.7, 0, 0.35));
    expect(trench(dug)).toBeLessThan(LAND - 0.12);
    expect(mean(dug) - mean(before)).toBeCloseTo(0, 2);
    await travel(4, 13);
    const left = near(await readLand(), 4, 0, 3.5);
    expect(left.every(({ state }) => (state & LOOSE) === 0)).toBe(true);
    expect(trench(left)).toBeCloseTo(trench(dug), 1);
    expect(mean(left) - mean(before)).toBeCloseTo(0, 2);
    await travel(13, 4);
    await tank.run(1);
    const back = near(await readLand(), 4, 0, 3.5);
    expect(trench(back)).toBeCloseTo(trench(dug), 1);
    expect(mean(back) - mean(before)).toBeCloseTo(0, 2);
  });

  it('survives a jump to somewhere else', async () => {
    const blade: Collider = { shape: 'box', position: [0, 9, 0], size: [0.25, 1, 1.4] };
    tank = await createTank(water, { ...solids, colliders: [blade] });
    await tank.run(0.5);
    await plow(blade, 3, 5, LAND + 0.15);
    const dug = near(await readLand(), 4, 0, 3.5);
    tank.water.detailCenter = [15, 0];
    await tank.run(0.5);
    const left = near(await readLand(), 4, 0, 3.5);
    expect(left.every(({ state }) => (state & LOOSE) === 0)).toBe(true);
    expect(mean(left)).toBeCloseTo(mean(dug), 2);
    const there = await grains();
    expect(there.length).toBeGreaterThan(5000);
  });

  it('lets the sea into what is dug next to it, and only there', { timeout: 90_000 }, async () => {
    const hollow = (x: number, z: number) => Math.hypot(x - 4, z) < 1;
    const canal = (x: number, z: number) => x < 1.5 && Math.abs(z) < 1;
    const height = (x: number, z: number) =>
      hollow(x, z) || canal(x, z) ? Math.min(surface(x), 0.45) : surface(x);
    tank = await createTank(
      { ...water, detailArea: { width: 9, depth: 8, center: [0, 0] } },
      {
        ...solids,
        terrain: {
          ...solids.terrain!,
          at: (x, z) => ({
            height: height(x, z),
            bed: height(x, z) - 0.2,
            isDry: hollow(x, z) || (canal(x, z) && x > COAST + 1),
          }),
        },
      },
    );
    // The rest of the sea only follows slowly, or it would overflow. This one has a very short edge.
    await tank.run(45);
    const columns = await readLand();
    const wet = (list: Columns) =>
      list.filter(({ state }) => (state & WET) !== 0).length / list.length;
    expect(wet(near(columns, -0.5, 0, 0.6))).toBeGreaterThan(0.9);
    expect(wet(near(columns, 4, 0, 0.6))).toBe(0);
  });
});
