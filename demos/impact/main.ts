import type { SphereCollider } from 'webgpu-solids-physics';
import { runDemo } from '../shared/run-demo';

/** Seconds between two balls. */
const INTERVAL = 1.6;
const BALLS: readonly Omit<SphereCollider, 'shape'>[] = [
  { position: [-0.55, 0.9, 0.1], radius: 0.09, density: 7800, color: '#59636b' },
  { position: [0.15, 0.85, -0.15], radius: 0.13, density: 900, color: '#d1662f' },
  { position: [0.7, 0.88, 0.15], radius: 0.1, density: 2500, color: '#3f7fa6' },
];

await runDemo({
  particles: 110_000,
  options: () => ({
    fill: [
      { material: 'dirt', height: 0.12 },
      { material: 'sand', base: 0.12, height: 0.3 },
    ],
  }),
  onStart: (solids) => {
    solids.onFrame(() => {
      // Every ball falls on its own, and starts again with the sand after a restart.
      const due = Math.min(Math.floor(solids.time / INTERVAL) + 1, BALLS.length);
      while (solids.colliders.length < due) {
        solids.colliders.push({ shape: 'sphere', ...BALLS[solids.colliders.length]! });
      }
    });
  },
});
