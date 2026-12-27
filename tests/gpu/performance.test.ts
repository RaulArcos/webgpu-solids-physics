import { describe, expect, it } from 'vitest';
import {
  createSimulation,
  device,
  profile,
  readBlockStates,
  readParticles,
  run,
  type TestOptions,
} from './harness';

const column: TestOptions = {
  tank: { width: 1.2, height: 0.5, depth: 0.3 },
  fill: [{ min: [-0.6, 0, -0.15], max: [-0.2, 0.3, 0.15] }],
};

async function outline(options: TestOptions) {
  const simulation = createSimulation({ ...column, ...options });
  await run(simulation, 1.2);
  const { positions } = await readParticles(simulation);
  simulation.destroy();
  return { count: positions.length, bins: profile(positions, -0.6, 0.4, 8), positions };
}

describe.skipIf(!device)('optimizations', () => {
  it('keep a bed at its height and put it to sleep', async () => {
    const simulation = createSimulation({ fill: [{ height: 0.15 }], sleep: true });
    await run(simulation, 1.5);
    const { positions } = await readParticles(simulation);
    const [, border, awake] = await readBlockStates(simulation);
    simulation.destroy();
    expect(profile(positions, -0.5, 0.5, 1)[0]).toBeCloseTo(0.145, 1);
    expect(border! + awake!).toBe(0);
  });

  it('wake a sleeping bed only where something lands', async () => {
    const simulation = createSimulation({ fill: [{ height: 0.12 }], sleep: true });
    await run(simulation, 1.5);
    simulation.addParticles({
      positions: new Float32Array([0, 0.16, 0]),
      material: 0,
      velocity: [0, -1, 0],
    });
    await run(simulation, 0.05);
    const [asleep, , awake] = await readBlockStates(simulation);
    simulation.destroy();
    expect(awake).toBeGreaterThan(0);
    expect(asleep).toBeGreaterThan(awake! * 5);
  });

  it('leave out nothing that is awake', async () => {
    const landOnBed = async (activeLists: boolean) => {
      const simulation = createSimulation({ fill: [{ height: 0.12 }], activeLists, sortEvery: 4 });
      await run(simulation, 1);
      const positions = Array.from({ length: 200 }, (_, i) => [
        ((i % 10) - 5) * 0.01,
        0.2 + Math.floor(i / 50) * 0.01,
        ((Math.floor(i / 10) % 5) - 2) * 0.01,
      ]);
      simulation.addParticles({ positions: new Float32Array(positions.flat()), material: 0 });
      await run(simulation, 0.8);
      const particles = await readParticles(simulation);
      const states = await readBlockStates(simulation);
      simulation.destroy();
      return { ...particles, states, bins: profile(particles.positions, -0.5, 0.5, 10) };
    };
    const [plain, listed] = [await landOnBed(false), await landOnBed(true)];
    // Nothing is left hanging in the air, and the pile has the same shape.
    expect(Math.max(...listed.positions.map(([, y]) => y))).toBeLessThan(0.17);
    listed.bins.forEach((height, i) => expect(height).toBeCloseTo(plain.bins[i]!, 1));
    expect(listed.states[0]).toBeGreaterThan(0);
  });

  it('do not change where the material ends up', async () => {
    const plain = await outline({ sleep: false, sortEvery: 0, packParticles: false });
    for (const change of [
      { sleep: true, sortEvery: 0, packParticles: false },
      { sleep: false, sortEvery: 4, packParticles: false },
      { sleep: false, sortEvery: 0, packParticles: true },
      { sleep: true, sortEvery: 4, packParticles: true, stepMargin: 0.65 },
    ]) {
      const { bins, count } = await outline(change);
      expect(count).toBe(plain.count);
      bins.forEach((height, i) => expect(Math.abs(height - plain.bins[i]!)).toBeLessThan(0.025));
    }
  });

  it('lose no particle while sorting', async () => {
    const { positions } = await outline({ sortEvery: 1 });
    expect(new Set(positions.map((p) => p.join())).size).toBe(positions.length);
  });

  it('stand on solid ground outside the focus', async () => {
    const simulation = createSimulation({ fill: [{ height: 0.2 }], focus: { depth: 0.08 } });
    const before = (await readParticles(simulation)).positions;
    await run(simulation, 1);
    const { positions } = await readParticles(simulation);
    simulation.destroy();
    expect(Math.min(...before.map(([, y]) => y))).toBeGreaterThan(0.115);
    const heights = positions.map(([, y]) => y).sort((a, b) => a - b);
    expect(heights[0]).toBeGreaterThan(0.09);
    expect(heights.at(-1)).toBeCloseTo(0.195, 1);
  });
});
