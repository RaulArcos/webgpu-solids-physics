import type { BoxCollider } from 'webgpu-water-physics';
import { runWaterDemo } from '../shared/run-water-demo';

/** Seconds between two waves. */
const PERIOD = 2.2;

const beach = (x: number, z: number) =>
  Math.min(0.05 + Math.max(x + 0.35, 0) * 0.33 + 0.012 * Math.sin(z * 9 + x * 4), 0.46);

await runWaterDemo({
  particles: 110_000,
  solids: () => ({ fill: [{ material: 'sand', height: beach }], maxFill: 0.4, dryingTime: 12 }),
  water: () => ({
    tank: { width: 2.8, height: 0.7, depth: 0.9 },
    fill: [{ min: [-1.4, 0, -0.45], max: [1.4, 0.24, 0.45] }],
    camera: { azimuth: -32, elevation: 24 },
  }),
  onStart: (water) => {
    const paddle: BoxCollider = {
      shape: 'box',
      position: [-1.35, 0.25, 0],
      size: [0.1, 0.6, 1],
      color: '#e8e6df',
    };
    water.colliders.push(paddle);
    water.onFrame(() => {
      const phase = (2 * Math.PI * water.time) / PERIOD;
      paddle.position = [-1.35 + 0.09 * (1 - Math.cos(phase)), 0.25, 0];
    });
  },
});
