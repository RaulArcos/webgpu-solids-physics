import type { Mesh, Quaternion } from 'webgpu-solids-physics';
import type { Swell } from 'webgpu-water-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';

interface Wave {
  /** Metres above the still sea. */
  readonly height: number;
  /** Metres that it rises for each metre along x and z. */
  readonly slope: readonly [x: number, z: number];
}

/** Metres over which something small feels how steep the water is. */
const REACH = 1.2;

/** The sea at one place, for what is only looked at. `exposure` is the share of the waves that gets there. */
export function waveAt(
  swells: readonly Swell[],
  x: number,
  z: number,
  time: number,
  depth: number,
  exposure: number,
): Wave {
  const at = (dx: number, dz: number) =>
    exposure * swellHeight(swells, x + dx, z + dz, time, depth);
  return {
    height: at(0, 0),
    slope: [
      (at(REACH, 0) - at(-REACH, 0)) / (2 * REACH),
      (at(0, REACH) - at(0, -REACH)) / (2 * REACH),
    ],
  };
}

/** The same waves as those of the sea, in metres. See swell.wgsl of the water engine. */
function swellHeight(
  swells: readonly Swell[],
  x: number,
  z: number,
  time: number,
  depth: number,
): number {
  let sum = 0;
  for (const { height, length, direction } of swells) {
    const size = Math.hypot(...direction);
    const number = (2 * Math.PI) / length;
    const frequency = Math.sqrt(9.81 * number * Math.tanh(number * depth));
    const phase = (number * (x * direction[0] + z * direction[1])) / size - frequency * time;
    sum += (height / 2) * Math.cos(phase);
  }
  return sum;
}

/** Turned to a heading, and then leaning with the slope of the water. */
export function leaning(heading: number, [slopeX, slopeZ]: Wave['slope']): Quaternion {
  const [s, c] = [Math.sin(heading / 2), Math.cos(heading / 2)];
  const [tx, tz] = [-slopeZ / 2, slopeX / 2];
  // The product of a small turn and one around y.
  const turned = [tx * c - tz * s, s, tz * c + tx * s, c] as const;
  const size = Math.hypot(...turned);
  return [turned[0] / size, turned[1] / size, turned[2] / size, turned[3] / size];
}

export function drawBuoy(): Mesh {
  const mesh = new MeshBuilder();
  const red: Finish = ['#c5362a', 0.4];
  mesh.cylinder([0, -0.4, 0], [0, 0.45, 0], 0.7, red, 18);
  mesh.cylinder([0, 0.45, 0], [0, 1.7, 0], 0.3, red, 14);
  mesh.cylinder([0, 1.1, 0], [0, 1.3, 0], 0.31, ['#f3efe6', 0.3], 14);
  mesh.cylinder([0, 1.7, 0], [0, 1.95, 0], 0.13, ['#fff3c8', 0.9], 10);
  return mesh.build();
}
