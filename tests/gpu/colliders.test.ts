import { describe, expect, it } from 'vitest';
import type { SphereCollider } from '../../src/simulation/collider';
import { createSimulation, device, readParticles, run, syncColliders } from './harness';

const RADIUS = 0.08;

async function drop(density: number): Promise<number> {
  const simulation = createSimulation({
    tank: { width: 0.6, height: 0.6, depth: 0.6 },
    fill: [{ height: 0.2 }],
  });
  const ball: SphereCollider = { shape: 'sphere', position: [0, 0.3, 0], radius: RADIUS, density };
  simulation.setColliders([ball], 0);
  await run(simulation, 1.5);
  await syncColliders(simulation);
  simulation.destroy();
  return ball.position[1];
}

describe.skipIf(!device)('colliders', () => {
  it('sink deeper the heavier they are', async () => {
    const [light, stone, steel] = [await drop(200), await drop(1500), await drop(7800)];
    expect(light).toBeGreaterThan(0.2 + 0.6 * RADIUS);
    expect(stone).toBeLessThan(light - 0.005);
    expect(steel).toBeLessThan(stone - 0.02);
    expect(steel).toBeGreaterThan(RADIUS * 0.9);
  });

  it('push the material out of their way', async () => {
    const simulation = createSimulation({ fill: [{ height: 0.15 }] });
    const ball: SphereCollider = { shape: 'sphere', position: [-0.3, 0.12, 0], radius: 0.1 };
    simulation.setColliders([ball], 0);
    for (let frame = 0; frame < 30; frame++) {
      ball.position = [-0.3 + frame * 0.02, 0.12, 0];
      simulation.setColliders([ball], 1 / 60);
      await run(simulation, 1 / 60);
    }
    const { positions } = await readParticles(simulation);
    simulation.destroy();
    const [x, y, z] = ball.position;
    const inside = positions.filter((p) => Math.hypot(p[0] - x, p[1] - y, p[2] - z) < 0.09);
    expect(inside.length).toBeLessThan(5);
  });
});
