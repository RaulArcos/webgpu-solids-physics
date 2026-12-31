import {
  combineRotations,
  rotateVector,
  rotationAround,
  type Pose,
  type Vec3,
} from 'webgpu-solids-physics';
import { CABIN as BARGE_CABIN } from '../coast/barge';
import { toBody } from '../excavator/geometry';
import { SHIPS, type ShipName } from '../vehicles/ships';
import type { LandMachine } from './fleet';

const AHEAD = [0, 0, 0, 1] as const;

/** Where the eyes of a driver are. Metres, from the middle of the machine on the ground. */
const LAND: Readonly<Record<Exclude<LandMachine, 'excavator'>, Vec3>> = {
  // Right in front of its windscreen, which is painted.
  truck: [3.2, 2.3, -0.5],
  bulldozer: [-0.6, 2.4, 0],
  loader: [0, 2.5, 0],
  roller: [0.25, 2.6, 0],
  buggy: [-0.3, 1.3, -0.27],
  racer: [-0.3, 1.24, -0.27],
};
/** The same in the plane of the arm of the excavator, and to the side of it. */
const EXCAVATOR = { ahead: 0.45, up: 1.45, aside: -0.75 } as const;
/** The same on a boat, in shares of half its length and half its height from the middle. */
const BOATS: Readonly<Record<Exclude<ShipName, 'hopper'>, readonly [ahead: number, up: number]>> = {
  dinghy: [-0.55, 0.85],
  workboat: [-0.1, 0.62],
  fireboat: [-0.1, 0.62],
  catamaran: [-0.26, 0.68],
  freighter: [-0.58, 0.74],
  container: [-0.58, 0.76],
  frigate: [0.27, 0.73],
};

/** The place that a machine is steered from. `swing` is how far an excavator has turned on its tracks. */
export function seatOf(name: LandMachine | ShipName | 'barge', swing = 0): Pose {
  if (name === 'excavator') {
    const { ahead, up, aside } = EXCAVATOR;
    return {
      position: toBody([ahead, up], aside, swing),
      rotation: rotationAround([0, 1, 0], (swing * 180) / Math.PI),
    };
  }
  if (name === 'barge') {
    const { x, length, from, to } = BARGE_CABIN;
    return { position: [x + 0.3 * length, from + 0.65 * (to - from), 0], rotation: AHEAD };
  }
  if (name === 'hopper') return { position: [-7.4, 3.95, 0], rotation: AHEAD };
  if (name in LAND) return { position: LAND[name as keyof typeof LAND], rotation: AHEAD };
  const [length, height] = SHIPS[name as ShipName].size;
  const [ahead, up] = BOATS[name as keyof typeof BOATS];
  return { position: [(ahead * length) / 2, (up * height) / 2, 0], rotation: AHEAD };
}

/** Where something is in the world that is fixed to something else. */
export function onBoard(machine: Pose, place: Pose): Pose {
  const [x, y, z] = rotateVector(machine.rotation, place.position);
  const [mx, my, mz] = machine.position;
  return {
    position: [mx + x, my + y, mz + z],
    rotation: combineRotations(machine.rotation, place.rotation),
  };
}
