import { expect, it } from 'vitest';
import { describe } from 'vitest';
import { rotateVector, rotationAround } from '../../src/math/quaternion';
import type { BucketCollider } from '../../src/simulation/collider';
import { createSimulation, device, readParticles, run, syncColliders } from './harness';

describe.skipIf(!device)('buckets', () => {
  it.each([0, 10])('hold what is in them, tilted by %d degrees', async (degrees) => {
    // Turned so that the opening looks up.
    const rotation = rotationAround([0, 0, 1], 180 + degrees);
    const simulation = createSimulation({
      tank: { width: 4, height: 4, depth: 3 },
      cells: 48 / 0.15 ** 3,
      fill: [{ min: [-0.35, 2.9, -0.5], max: [0.35, 3.2, 0.5] }],
    });
    const bucket: BucketCollider = {
      shape: 'bucket',
      position: [0, 2.8, 0],
      rotation,
      size: [1.3, 0.72, 1.25],
      measureLoad: true,
    };
    simulation.setColliders([bucket], 1 / 60);
    await run(simulation, 3);
    simulation.setColliders([bucket], 1 / 60);
    await syncColliders(simulation);
    const { positions } = await readParticles(simulation);
    const held = positions.filter(([, y]) => y > 2.2).length / positions.length;
    const mass = 1600 * 0.7 * 0.3 * 1;
    simulation.destroy();
    expect(rotateVector(rotation, [0, 1, 0])[1]).toBeLessThan(0);
    expect(held).toBeGreaterThan(0.97);
    expect(-bucket.load!.force[1] / 9.81 / mass).toBeCloseTo(1, 0.5);
  });
});
