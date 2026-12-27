import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../../src/math/vec3';
import type { MaterialName } from '../../src/simulation/material';
import { createSimulation, device, GRAVITY, mean, profile, readParticles, run } from './harness';

const heights = (positions: readonly Vec3[]) => positions.map(([, y]) => y);
const tank = { width: 1.6, height: 0.5, depth: 0.3 };

/** Lets a block fall over and tells how far it ran out and how high it still is. */
async function collapse(material: MaterialName) {
  const simulation = createSimulation({
    tank,
    materials: [material],
    fill: [{ min: [-0.8, 0, -0.15], max: [-0.45, 0.35, 0.15] }],
  });
  await run(simulation, 2);
  const { positions, relativeDensity } = await readParticles(simulation);
  simulation.destroy();
  const across = positions.map(([x]) => x).sort((a, b) => a - b);
  return {
    reach: across[Math.floor(across.length * 0.98)]! + 0.8,
    height: profile(positions, -0.8, -0.7, 1)[0]!,
    density: mean(relativeDensity),
  };
}

describe.skipIf(!device)('piles', () => {
  it('fall like everything else', async () => {
    const simulation = createSimulation({
      fill: [{ min: [-0.1, 0.35, -0.1], max: [0.1, 0.45, 0.1] }],
    });
    const before = mean(heights((await readParticles(simulation)).positions));
    await run(simulation, 0.15);
    const after = mean(heights((await readParticles(simulation)).positions));
    simulation.destroy();
    expect(before - after).toBeCloseTo(0.5 * 9.81 * 0.15 ** 2, 2);
  });

  it('hold a slope that is flatter than their friction angle, and not a steeper one', async () => {
    const slopeAfter = async (degrees: number) => {
      const rise = Math.tan((degrees * Math.PI) / 180);
      const simulation = createSimulation({
        tank,
        fill: [{ height: (x) => Math.max(0.25 - (x + 0.4) * rise, 0.03) }],
      });
      await run(simulation, 1.5);
      const { positions } = await readParticles(simulation);
      simulation.destroy();
      const [high, low] = [
        profile(positions, -0.42, -0.38, 1)[0]!,
        profile(positions, -0.22, -0.18, 1)[0]!,
      ];
      return (Math.atan((high - low) / 0.2) * 180) / Math.PI;
    };
    expect(Math.abs((await slopeAfter(20)) - 20)).toBeLessThan(3);
    expect(await slopeAfter(50)).toBeLessThan(36);
  });

  it('depend on the material', async () => {
    const [sand, clay, mud] = [
      await collapse('sand'),
      await collapse('clay'),
      await collapse('mud'),
    ];
    expect(sand.reach).toBeGreaterThan(clay.reach * 1.1);
    expect(clay.height).toBeGreaterThan(mud.height * 1.2);
  });

  it('stay bent after a push, unless they are springy', async () => {
    const swingBack = async (springiness: number) => {
      const simulation = createSimulation({
        materials: [{ base: 'clay', springiness }],
        fill: [{ min: [-0.15, 0, -0.15], max: [0.15, 0.3, 0.15] }],
      });
      await run(simulation, 0.3);
      simulation.setGravity([6, -9.81, 0]);
      await run(simulation, 0.12);
      simulation.setGravity(GRAVITY);
      let travelled = 0;
      let previous = -Infinity;
      for (let i = 0; i < 25; i++) {
        await run(simulation, 0.03);
        const now = mean((await readParticles(simulation)).positions.map(([x]) => x));
        travelled += Math.max(previous - now, 0);
        previous = now;
      }
      simulation.destroy();
      return travelled;
    };
    expect(await swingBack(0)).toBeLessThan((await swingBack(1)) * 0.7);
  });

  it.each(['sand', 'gravel', 'dirt', 'clay', 'mud', 'snow'] as const)(
    '%s keeps its volume',
    async (material) => {
      expect(Math.abs((await collapse(material)).density - 1)).toBeLessThan(0.12);
    },
  );
});
