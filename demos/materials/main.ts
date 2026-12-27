import type { MaterialName } from 'webgpu-solids-physics';
import { runDemo } from '../shared/run-demo';

const MATERIALS: readonly MaterialName[] = ['sand', 'gravel', 'dirt', 'clay', 'mud', 'snow'];
const WIDTH = 3.6;
const LANE = WIDTH / MATERIALS.length;

// Six blocks of the same size, each in its own lane. Only the material decides what is left.
await runDemo({
  particles: 110_000,
  options: () => ({
    tank: { width: WIDTH, height: 0.7, depth: 1.3 },
    fill: MATERIALS.map((material, i) => ({
      material,
      min: [-WIDTH / 2 + LANE * (i + 0.14), 0, -0.6],
      max: [-WIDTH / 2 + LANE * (i + 0.86), 0.45, -0.1],
    })),
    camera: { azimuth: 14, elevation: 30, zoom: 1.3 },
  }),
});
