import { expect, it } from 'vitest';
import { StructArray } from '../../src/gpu/struct';
import type { Vec3 } from '../../src/math/vec3';
import { FrameLayout } from '../../src/rendering/layouts';
import { VisibleParticles } from '../../src/rendering/visible-particles';
import { createSimulation, device, readBuffer, run } from './harness';

it.skipIf(!device)('draws loose particles in pieces, but only close to the camera', async () => {
  const simulation = createSimulation({ fill: [] });
  // Too far apart to touch.
  const drops = [-0.3, 0, 0.3].flatMap((x) => [x, 0.3, 0]);
  simulation.addParticles({ positions: new Float32Array(drops), material: 0 });
  await run(simulation, 0.05);

  const { cellSize, tankOrigin } = simulation.config;
  const frameBuffer = simulation.device.createBuffer({
    size: FrameLayout.size,
    usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
  });
  const visible = new VisibleParticles(simulation, frameBuffer, true);
  const countFrom = async (cameraPosition: Vec3) => {
    const frame = new StructArray(FrameLayout);
    frame.set(0, { cameraPosition, cellSize, tankMin: tankOrigin, splitReach: 1 });
    simulation.device.queue.writeBuffer(frameBuffer, 0, frame.data);
    const encoder = simulation.device.createCommandEncoder();
    visible.record(encoder);
    simulation.device.queue.submit([encoder.finish()]);
    const draw = await readBuffer(simulation.device, visible.draw, visible.draw.size);
    return new Uint32Array(draw.buffer)[1];
  };
  expect(await countFrom([0, 0.3, 0.3])).toBe(3 * 8);
  expect(await countFrom([0, 0.3, 5])).toBe(3);
  visible.destroy();
  simulation.destroy();
});
