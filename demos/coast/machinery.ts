import type { BoatCollider, BoxCollider, Fin, Propeller, Vec3 } from 'webgpu-water-physics';

/** What drives and steers a ship. The water does the rest, so nothing here knows how fast it will go. */
export interface MachineryType {
  /** N of all propellers together while standing still. */
  readonly thrust: number;
  /** Side by side under the stern, with a rudder behind each. */
  readonly propellers: 1 | 2 | 3 | 4;
  /** Metres. */
  readonly propellerRadius: number;
  /** Share of half the width at which two propellers are on each side. Defaults to 0.45. */
  readonly spread?: number;
  /** m² of all rudders together. 0 for an outboard motor, which turns the propeller instead. */
  readonly rudderArea: number;
  /** m² of plates below the hull that keep it from sliding sideways. */
  readonly keelArea: number;
  /**
   * Where those plates are, as shares of half the length ahead of the middle. Further back they hold a fast boat
   * on its course, like the feathers of an arrow.
   */
  readonly keels?: readonly number[];
  /**
   * Radians that the shafts slope, as on small fast boats. They lift the stern a little that way, or the bow
   * would rise too far. Defaults to 0.
   */
  readonly shaftSlope?: number;
  /** m² of the slope below the bow of a barge, on which it rides up on the water ahead. */
  readonly bowArea?: number;
  /** m² of the flaps under the stern of a fast boat. The faster it goes, the more they press its bow down. */
  readonly trimArea?: number;
  /**
   * m² of the two bilge keels: flat plates along the lower edges of the hull. They have to push water up and down when
   * the boat rolls or jumps, which calms it.
   */
  readonly bilgeArea?: number;
  /** Share of the thrust that moves from the propellers on the inside of a bend to those on the outside. */
  readonly twist?: number;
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
  /**
   * `power` is a share of the thrust, negative in reverse. `rudder` goes from -1, right, to 1, left. With
   * little power, propellers on both sides work against each other to turn the ship on the spot.
   */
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
/**
 * Where each propeller is, for every number of them: beside the middle as a share of half the width,
 * and radii ahead of the stern. The outer ones of many are further ahead, where the hull is wider.
 */
const PLACES = {
  1: [[0, 0]],
  2: [
    [-1, 0],
    [1, 0],
  ],
  3: [
    [-0.55, 2.5],
    [0, 0],
    [0.55, 2.5],
  ],
  4: [
    [-0.64, 3],
    [-0.23, 0],
    [0.23, 0],
    [0.64, 3],
  ],
} as const satisfies Record<MachineryType['propellers'], readonly (readonly [number, number])[]>;
/** Share of the thrust with which they turn a ship that is not under way. */
const TURNING_POWER = 0.4;
/** Radians between the slope below a bow and the water, and the same for the flaps under a stern. */
const BOW_SLOPE = 0.35;
const TRIM_SLOPE = 0.03;
/** Where the bilge keels are, as shares of half the width and of half the length ahead of the middle. */
const BILGE_SPREAD = 0.7;
const BILGE_PLACE = -0.2;
/** The keel is two plates this far from the middle, so that it also resists a spin. */
const KEEL_ENDS = [-0.35, 0.45] as const;
/** Boats with an outboard motor have a short one that they turn around. */
const SHORT_KEEL = [0] as const;
const SIDEWAYS: Vec3 = [0, 0, 1];

/** Puts propellers, rudders and a keel below a floating solid with its bow towards +X. */
export function installMachinery(
  ship: BoatCollider | BoxCollider,
  type: MachineryType,
  { reach: [length, width], bottom, waterline }: HullPlace,
): Controls {
  const { propellerRadius: radius, rudderArea, keelArea, bowArea = 0, shaftSlope = 0 } = type;
  /** The way the propellers push, turned by `angle` to steer. */
  const shaftTowards = (angle: number): Vec3 => {
    const level = Math.cos(shaftSlope);
    return [level * Math.cos(angle), Math.sin(shaftSlope), level * Math.sin(angle)];
  };
  const isOutboard = rudderArea === 0;
  const { propellers: count, spread = 0.45, trimArea = 0, bilgeArea = 0, twist = 0 } = type;
  const places = PLACES[count].map(
    ([side, ahead]) => [count === 2 ? side * spread : side, ahead] as const,
  );
  const depth = Math.min(bottom, waterline - radius - COVER);
  const propellers = places.map(([side, ahead]): Propeller => ({
    position: [-STERN * length + ahead * radius, depth, side * width],
    radius,
    thrust: 0,
    direction: shaftTowards(0),
    mount: isOutboard ? 'outboard' : 'shaft',
  }));
  const rudders = (isOutboard ? [] : places).map(([side, ahead]): Fin => ({
    position: [-STERN * length + (ahead - RUDDER_GAP) * radius, depth, side * width],
    normal: SIDEWAYS,
    area: rudderArea / places.length,
  }));
  const plates = type.keels ?? (isOutboard ? SHORT_KEEL : KEEL_ENDS);
  const keels = plates.map((along): Fin => ({
    position: [along * length, bottom, 0],
    normal: SIDEWAYS,
    area: keelArea / plates.length,
  }));
  ship.propellers = propellers;
  const bows = (bowArea > 0 ? [-0.5, 0.5] : []).map((side): Fin => ({
    position: [0.94 * length, (bottom + waterline) / 2, side * width],
    normal: [-Math.sin(BOW_SLOPE), Math.cos(BOW_SLOPE), 0],
    area: bowArea / 2,
  }));
  const flaps = (trimArea > 0 ? [-spread, spread] : []).map((side): Fin => ({
    position: [-STERN * length, bottom, side * width],
    normal: [-Math.sin(TRIM_SLOPE), Math.cos(TRIM_SLOPE), 0],
    area: trimArea / 2,
  }));
  const bilges = (bilgeArea > 0 ? [-BILGE_SPREAD, BILGE_SPREAD] : []).map((side): Fin => ({
    position: [BILGE_PLACE * length, bottom, side * width],
    normal: [0, 1, 0],
    area: bilgeArea / 2,
  }));
  ship.fins = [...keels, ...rudders, ...bows, ...flaps, ...bilges];

  return {
    set(power, side) {
      const angle = side * LARGEST_ANGLE;
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      const spare = Math.max(TURNING_POWER - Math.abs(power), twist * Math.abs(power));
      for (const propeller of propellers) {
        const share = power + side * spare * Math.sign(propeller.position[2]);
        propeller.thrust = (share * type.thrust) / propellers.length;
        if (isOutboard) propeller.direction = shaftTowards(angle);
      }
      for (const rudder of rudders) rudder.normal = [-s, 0, c];
    },
  };
}
