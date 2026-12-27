import { rotationAround, type BoxCollider } from 'webgpu-solids-physics';
import { runDemo } from '../shared/run-demo';

/** Seconds for the blade to go there and back. */
const PERIOD = 14;

await runDemo({
  particles: 150_000,
  options: () => ({
    tank: { width: 3, height: 0.8, depth: 1.2 },
    fill: [
      { material: 'clay', height: 0.1 },
      {
        material: 'dirt',
        base: 0.1,
        height: (x, z) => 0.24 + 0.03 * Math.sin(x * 5) * Math.cos(z * 6),
      },
    ],
    camera: { azimuth: 30, elevation: 28 },
  }),
  onStart: (solids) => {
    const blade: BoxCollider = {
      shape: 'box',
      position: [-1.2, 0.34, 0],
      size: [0.06, 0.34, 0.75],
      rotation: rotationAround([0, 0, 1], -12),
      color: '#e0a020',
    };
    solids.colliders.push(blade);
    let time = 0;
    solids.onFrame((elapsed) => {
      time = (time + elapsed) % PERIOD;
      const phase = time / PERIOD;
      // Forward with the blade down, then back above the ground.
      const isPushing = phase < 0.6;
      const t = isPushing ? phase / 0.6 : 1 - (phase - 0.6) / 0.4;
      const lift = isPushing ? 0 : 0.28 * Math.sin((Math.PI * (phase - 0.6)) / 0.4) ** 0.5;
      blade.position = [-1.2 + 2.1 * t, 0.32 + lift, 0];
    });
  },
});
