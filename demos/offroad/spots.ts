import type { Place } from '../shared/shapes';
import type { Bulky } from '../vehicles/apart';
import { isInside } from './boundary';
import type { Level } from './level';

/** Metres between machines, and between a hull and the ground below it. */
const ROOM = 1.5;
const BELOW_KEEL = 0.3;
/** Metres above the sea from which it counts as land, and the steepest place there, up and down over it. */
const DRY = 0.15;
const UNEVEN = 0.9;
/** Metres from one ring of places to the next. */
const STEP = 2.5;
const FURTHEST = 400;

interface Size {
  readonly halfLength: number;
  readonly halfWidth: number;
}

/** The nearest dry and fairly level place with room for a machine, whichever way it points. */
export function findLand(level: Level, near: Place, size: Size, others: readonly Bulky[]) {
  const reach = Math.hypot(size.halfLength, size.halfWidth);
  return nearest(near, reach + ROOM, (place) => {
    if (!isFree(level, place, size, others)) return false;
    const heights = footprint(place, { halfLength: reach, halfWidth: reach }).map((at) =>
      level.surface(...at),
    );
    const lowest = Math.min(...heights);
    return lowest > level.seaLevel + DRY && Math.max(...heights) - lowest < UNEVEN;
  });
}

/** The nearest place where a ship that points along x floats, `draught` metres deep. */
export function findWater(
  level: Level,
  near: Place,
  size: Size & { readonly draught: number },
  others: readonly Bulky[],
) {
  const deepEnough = level.seaLevel - size.draught - BELOW_KEEL;
  return nearest(
    near,
    0,
    (place) =>
      isFree(level, place, size, others) &&
      footprint(place, size).every((at) => level.surface(...at) < deepEnough),
  );
}

const isFree = (level: Level, place: Place, size: Size, others: readonly Bulky[]) =>
  footprint(place, size).every((at) => isInside(level.world, at, ROOM)) &&
  others.every(
    ({ pose: { position }, halfLength }) =>
      Math.hypot(position[0] - place[0], position[2] - place[1]) >
      size.halfLength + halfLength + ROOM,
  );

/** Places all over a rectangle, close enough that no bank is missed. */
function footprint([x, z]: Place, { halfLength, halfWidth }: Size): readonly Place[] {
  const shares = [-1, -0.5, 0, 0.5, 1];
  return shares.flatMap((along) =>
    shares.map((aside): Place => [x + along * halfLength, z + aside * halfWidth]),
  );
}

/** Looks in rings around a place, from the inside out. */
function nearest([x, z]: Place, from: number, fits: (place: Place) => boolean): Place | null {
  for (let radius = from; radius < FURTHEST; radius += STEP) {
    const count = Math.max(Math.ceil((2 * Math.PI * radius) / STEP), 1);
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * 2 * Math.PI;
      const place: Place = [x + radius * Math.cos(angle), z + radius * Math.sin(angle)];
      if (fits(place)) return place;
    }
  }
  return null;
}
