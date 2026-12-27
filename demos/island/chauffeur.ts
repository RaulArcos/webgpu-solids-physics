import type { Vec3 } from 'webgpu-solids-physics';
import { RING } from './island';
import { placeOnRoad } from './traffic';
import type { Truck, Wheel } from './truck';

/** Metres that it looks ahead, standing still and per m/s. */
const LOOK_AHEAD = 4.5;
const LOOK_AHEAD_PER_SPEED = 0.55;
/** Metres in front of it that have to be free. */
const CLEAR = 13;

/** Drives the truck around the island on the right side of the road. */
export class Chauffeur {
  running = false;

  read(truck: Truck, others: readonly Vec3[]): Wheel {
    const [x, , z] = truck.body.position;
    const along = nearestOnRing(x, z);
    const direction = 1;
    const reach = LOOK_AHEAD + LOOK_AHEAD_PER_SPEED * Math.abs(truck.speed);
    const goal = placeOnRoad(along + reach * direction, direction).position;
    const wanted = Math.atan2(-(goal[2] - z), goal[0] - x);
    const off = Math.atan2(Math.sin(wanted - truck.heading), Math.cos(wanted - truck.heading));
    const { heading } = truck;
    const isBlocked = others.some(([ox, , oz]) => {
      const [dx, dz] = [ox - x, oz - z];
      const ahead = dx * Math.cos(heading) - dz * Math.sin(heading);
      const aside = dx * Math.sin(heading) + dz * Math.cos(heading);
      return ahead > 0 && ahead < CLEAR && Math.abs(aside) < 2.2;
    });
    // Slower in bends, so that it stays on its side.
    const pace = Math.max(0.85 - Math.abs(off) * 1.1, 0.25);
    return {
      drive: isBlocked ? 0 : pace,
      steer: Math.min(Math.max(off * 2.4, -1), 1),
      tip: truck.tilt > 0 ? -1 : 0,
    };
  }
}

function nearestOnRing(x: number, z: number): number {
  let best = 0;
  let nearest = Infinity;
  RING.points.forEach(([px, pz], i) => {
    const distance = Math.hypot(px - x, pz - z);
    if (distance < nearest) [best, nearest] = [i, distance];
  });
  return best;
}
