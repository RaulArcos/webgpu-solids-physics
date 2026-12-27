import type { SphereCollider } from 'webgpu-solids-physics';
import { runDemo } from '../shared/run-demo';

const hills = (x: number, z: number) =>
  0.42 +
  0.2 * Math.sin(x * 1.7 + 0.6) * Math.cos(z * 1.9) +
  0.08 * Math.sin(x * 4.1 - z * 2.3) +
  0.03 * Math.sin(x * 9 + z * 7);

const RADIUS = 0.17;

// A landscape of 24 square metres. Only a thin loose layer is made of particles.
await runDemo({
  particles: 700_000,
  performance: { focus: { depth: 0.14 } },
  options: () => ({
    tank: { width: 6, height: 1.2, depth: 4 },
    fill: [
      { material: 'clay', height: (x, z) => hills(x, z) - 0.22 },
      {
        material: 'dirt',
        base: (x, z) => hills(x, z) - 0.22,
        height: (x, z) => hills(x, z) - 0.05,
      },
      {
        // Sand has blown into the valleys, and snow lies on the tops.
        material: 'sand',
        base: (x, z) => hills(x, z) - 0.05,
        height: (x, z) => (hills(x, z) < 0.5 ? hills(x, z) : 0),
      },
      {
        material: 'snow',
        base: (x, z) => hills(x, z) - 0.05,
        height: (x, z) => (hills(x, z) >= 0.5 ? hills(x, z) + 0.02 : 0),
      },
    ],
    camera: { azimuth: 24, elevation: 32 },
  }),
  onStart: (solids) => {
    const boulder: SphereCollider = {
      shape: 'sphere',
      position: [-0.6, 1.0, 0],
      radius: RADIUS,
      density: 2600,
      color: '#77736c',
    };
    solids.colliders.push(boulder);
    let time = 0;
    solids.onFrame((elapsed) => {
      time += elapsed;
      const mass = 2600 * (4 / 3) * Math.PI * RADIUS ** 3;
      // Something to look at: the boulder is dragged around in a wide circle.
      boulder.force = [mass * 5 * Math.cos(time * 0.5), 0, mass * 5 * Math.sin(time * 0.5)];
    });
  },
});
