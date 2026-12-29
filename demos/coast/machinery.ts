import type { BoatCollider, BoxCollider, Fin, Propeller, Vec3 } from 'webgpu-water-physics';

/** What drives and steers a ship. The water does the rest, so nothing here knows how fast it will go. */
export interface MachineryType {
  /** N of all propellers together while standing still. */
  readonly thrust: number;
  /** One in the middle, or one on each side with a rudder behind each. */
  readonly propellers: 1 | 2;
  /** Metres. */
  readonly propellerRadius: number;
  /** m² of all rudders together. 0 for an outboard motor, which turns the propeller instead. */
  readonly rudderArea: number;
  /** m² of plates below the hull that keep it from sliding sideways. */
  readonly keelArea: number;
}

/** Where they go on a hull, in metres. */
export interface HullPlace {
  /** Half the length of the hull and half its width. */
  readonly reach: readonly [length: number, width: number];
  /** Height of the bottom of the hull and of the waterline, from the middle of the solid. */
  readonly bottom: number;
  readonly waterline: number;
}

/** The engine and the rudder of one ship. */
export interface Controls {
  /** `power` is a share of the thrust, negative in reverse. `rudder` goes from -1, right, to 1, left. */
  set(power: number, rudder: number): void;
}

/** Radians to each side. A rudder that turns further mostly brakes. */
const LARGEST_ANGLE = 0.6;
/** Under the end of the hull, as a share of half its length. */
const STERN = 0.88;
/** Metres of water above the tips of a propeller, or it would draw air. */
const COVER = 0.25;
/** Radii from a propeller to the rudder behind it. */
const RUDDER_GAP = 1.4;
/** Share of half the width between the middle and a propeller on the side. */
const APART = 0.45;
/** The keel is two plates this far from the middle, so that it also resists a spin. */
const KEEL_ENDS = [-0.35, 0.45] as const;
const SIDEWAYS: Vec3 = [0, 0, 1];

/** Puts propellers, rudders and a keel below a floating solid with its bow towards +X. */
export function installMachinery(
  ship: BoatCollider | BoxCollider,
  type: MachineryType,
  { reach: [length, width], bottom, waterline }: HullPlace,
): Controls {
  const { propellerRadius: radius, rudderArea, keelArea } = type;
  const isOutboard = rudderArea === 0;
  const sides = type.propellers === 1 ? [0] : [-APART * width, APART * width];
  const depth = Math.min(bottom, waterline - radius - COVER);
  const propellers = sides.map((side): Propeller => ({
    position: [-STERN * length, depth, side],
    radius,
    thrust: 0,
    direction: [1, 0, 0],
    mount: isOutboard ? 'outboard' : 'shaft',
  }));
  const rudders = (isOutboard ? [] : sides).map((side): Fin => ({
    position: [-STERN * length - RUDDER_GAP * radius, depth, side],
    normal: SIDEWAYS,
    area: rudderArea / sides.length,
  }));
  const keels = KEEL_ENDS.map((along): Fin => ({
    position: [along * length, bottom, 0],
    normal: SIDEWAYS,
    area: keelArea / KEEL_ENDS.length,
  }));
  ship.propellers = propellers;
  ship.fins = [...keels, ...rudders];

  return {
    set(power, side) {
      const angle = side * LARGEST_ANGLE;
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      for (const propeller of propellers) {
        propeller.thrust = (power * type.thrust) / propellers.length;
        if (isOutboard) propeller.direction = [c, 0, s];
      }
      for (const rudder of rudders) rudder.normal = [-s, 0, c];
    },
  };
}
