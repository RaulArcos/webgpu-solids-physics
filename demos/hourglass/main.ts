import { rotationAround, type BoxCollider } from 'webgpu-solids-physics';
import { runDemo } from '../shared/run-demo';

/** Half the width of the hole, in metres. */
const HOLE = 0.055;
const SLOPE = 45;
const HEIGHT = 0.62;
const THICKNESS = 0.05;

/** Four sloping boards that leave a square hole in the middle. */
function funnel(): BoxCollider[] {
  const length = 0.8;
  const along = Math.cos((SLOPE * Math.PI) / 180);
  const reach = (length / 2) * along + (THICKNESS / 2) * along;
  const board = (axis: 'x' | 'z', side: 1 | -1): BoxCollider => ({
    shape: 'box',
    position:
      axis === 'x'
        ? [side * (HOLE + reach), HEIGHT + (length / 2) * along - (THICKNESS / 2) * along, 0]
        : [0, HEIGHT + (length / 2) * along - (THICKNESS / 2) * along, side * (HOLE + reach)],
    size: axis === 'x' ? [length, THICKNESS, 1.2] : [1.2, THICKNESS, length],
    rotation:
      axis === 'x'
        ? rotationAround([0, 0, 1], side * SLOPE)
        : rotationAround([1, 0, 0], -side * SLOPE),
    color: '#5f7480',
  });
  return [board('x', 1), board('x', -1), board('z', 1), board('z', -1)];
}

await runDemo({
  particles: 60_000,
  // The sand piles up from the floor, so the height at the start says little.
  performance: { stepHeight: 'tank' },
  options: () => ({
    tank: { width: 1, height: 1.4, depth: 1 },
    fill: [{ min: [-0.42, 1.12, -0.42], max: [0.42, 1.36, 0.42] }],
    colliders: funnel(),
    colliderFriction: 0.2,
    camera: { azimuth: 30, elevation: 14 },
  }),
});
