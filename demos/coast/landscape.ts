import type { Fill, MaterialOptions, TankSize, Vec3 } from 'webgpu-solids-physics';
import { SOILS } from '../excavator/terrain';

export const TANK: TankSize = { width: 36, height: 7.5, depth: 22 };
export const SEA_LEVEL = 2.75;
export const LAND = 3.1;
const SEABED = 0.4;
/** How deep one can dig before hitting rock, in metres. */
export const DIG_DEPTH = 1.4;

/** Where the excavator starts, facing +x with the barge on its left. */
export const START = [-3.4, 0] as const;
/** Where the barge is moored. */
export const BERTH = [-2, -5.7] as const;

/** Middle of the wall that holds back the land along the harbour. */
export const QUAY = { from: -13, to: 8.8, z: -3.6, thickness: 0.8, top: LAND + 0.35 } as const;
const QUAY_BACK = QUAY.z + QUAY.thickness / 2;

/** The ditch runs from behind the beach to a moat around the castle. */
const DITCH = { from: 12.5, to: -7, z: 5, floor: 1.4, halfWidth: 0.9 } as const;
/** All that is between the ditch and the sea. */
export const PLUG = { x: 7.9, z: DITCH.z, top: 2.85 } as const;
export const CASTLE = [-10.5, 4.6] as const;
/** Where the machine stands to open the ditch, within reach of the plug. */
export const DITCH_SIDE = [5.4, 0.5] as const;
const MOAT = { inner: 2.9, outer: 4.2 } as const;
const BANK_SLOPE = 1.15;

export const LIGHTHOUSE = [14.4, 8] as const;
export const SHED: Vec3 = [-15.2, LAND, -7.6];

const smooth = (t: number) => {
  const s = Math.min(Math.max(t, 0), 1);
  return s * s * (3 - 2 * s);
};
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** The land before anyone dug a ditch. */
function naturalLevel(x: number, z: number): number {
  const bumps =
    0.09 * Math.sin(x * 0.9 + 0.6) * Math.cos(z * 0.8) + 0.05 * Math.sin(x * 2.1 - z * 1.7);
  // Level where the machine works.
  const flat = smooth(1.8 - Math.hypot(x - START[0], z - START[1]) / 5);
  const land = LAND + bumps * (1 - flat);
  const beach = mix(land, SEABED + 0.5 * bumps, smooth((x - 7.2) / 7.4));
  const bank = mix(SEABED, land, smooth((-8.4 - x) / 4.4));
  if (x < QUAY.to) return z < QUAY_BACK ? bank : beach;
  // Past the end of the quay the beach runs out into the harbour.
  return mix(bank, beach, smooth((z + 6) / 4.5));
}

const fromCastle = (x: number, z: number) => Math.hypot(x - CASTLE[0], z - CASTLE[1]);

export function groundLevel(x: number, z: number): number {
  const natural = naturalLevel(x, z);
  if (z < QUAY_BACK) return natural;
  const along = Math.min(Math.max(x, DITCH.to), DITCH.from);
  const aside = Math.hypot(x - along, z - DITCH.z);
  const ditch = DITCH.floor + Math.max(aside - DITCH.halfWidth, 0) * BANK_SLOPE;
  const radius = fromCastle(x, z);
  const moat = DITCH.floor + Math.max(radius - MOAT.outer, 0) * BANK_SLOPE;
  const island = LAND - Math.max(radius - MOAT.inner + 1.2, 0) * BANK_SLOPE;
  const isBetweenBanks = Math.abs(z - DITCH.z) < 2.6;
  // About as steep as sand can stand.
  const plug = isBetweenBanks ? PLUG.top - Math.abs(x - PLUG.x) * 0.62 : 0;
  return Math.max(Math.min(natural, ditch, moat), Math.min(island, natural), plug);
}

/** The hard standing next to the ditch. */
const PAD = { radius: 2.2, base: LAND - 1 } as const;
const isPacked = (x: number, z: number) =>
  Math.hypot(x - DITCH_SIDE[0], z - DITCH_SIDE[1]) < PAD.radius;

function isSandy(x: number, z: number): boolean {
  if (isPacked(x, z)) return false;
  if (z < QUAY_BACK) return x > -9.5 + 0.4 * Math.sin(z * 1.7);
  // Sand would not stand as steep as the sides of the ditch, so only what plugs it is sand.
  const besideDitch = Math.abs(z - DITCH.z) < 2.6 + 0.2 * Math.sin(x * 2.3);
  const shore = besideDitch ? PLUG.x - 1.6 : 6 + 0.5 * Math.sin(z * 0.9);
  return x > shore || fromCastle(x, z) < MOAT.inner + 0.3;
}

/** Something on top of the ground, as a height above it. */
function onTop(material: string, rise: (x: number, z: number) => number): Fill {
  return {
    material,
    // The small gap keeps the ground below from counting as part of it, so all of it is loose.
    base: (x, z) => groundLevel(x, z) + 0.002,
    height: (x, z) => groundLevel(x, z) + rise(x, z),
  };
}

/** A round heap that ends at a height, whatever is below it. */
const heap =
  (cx: number, cz: number, radius: number, top: number) =>
  (x: number, z: number): number =>
    top - ((top - SEABED) * Math.hypot(x - cx, z - cz)) / radius - groundLevel(x, z);

function castle(x: number, z: number): number {
  const [dx, dz] = [Math.abs(x - CASTLE[0]), Math.abs(z - CASTLE[1])];
  const side = Math.max(dx, dz);
  // Everything gets narrower towards the top, like out of a bucket.
  const mound = (distance: number, halfWidth: number, height: number) =>
    Math.min(Math.max((halfWidth - distance) * 5, 0), height);
  const isGate = x > CASTLE[0] && dz < 0.35;
  const wall = isGate ? 0 : mound(Math.abs(side - 1.25), 0.42, 0.65);
  const tower = mound(Math.hypot(dx - 1.25, dz - 1.25), 0.62, 1.15);
  const keep = mound(side, 0.72, 1.6);
  return Math.max(wall, tower, keep);
}

export const COAST_SOILS: Readonly<Record<string, MaterialOptions>> = {
  topsoil: SOILS.topsoil!,
  subsoil: SOILS.subsoil!,
  // Rolled until it carries a machine that turns on the spot.
  packed: {
    base: 'dirt',
    color: '#6b5848',
    friction: 45,
    cohesion: 60_000,
    dampCohesion: 60_000,
    brittleness: 0,
    grainSize: 0.03,
  },
  sand: { ...SOILS.sand!, dampCohesion: 900 },
  gravel: SOILS.gravel!,
  // Wet sand that somebody patted into shape.
  castle: {
    base: 'sand',
    color: '#d8b277',
    cohesion: 25_000,
    dampCohesion: 25_000,
    brittleness: 1,
    healing: 0,
    grainSize: 0.02,
  },
};

const TOPSOIL = 0.45;

export const LAYERS: readonly Fill[] = [
  {
    material: 'subsoil',
    height: (x, z) =>
      isSandy(x, z)
        ? 0
        : Math.min(groundLevel(x, z), isPacked(x, z) ? PAD.base : naturalLevel(x, z) - TOPSOIL),
  },
  {
    material: 'topsoil',
    base: (x, z) => naturalLevel(x, z) - TOPSOIL,
    height: (x, z) => (isSandy(x, z) || isPacked(x, z) ? 0 : groundLevel(x, z)),
  },
  { material: 'sand', height: (x, z) => (isSandy(x, z) ? groundLevel(x, z) : 0) },
  {
    material: 'packed',
    base: () => PAD.base,
    height: (x, z) => (isPacked(x, z) ? groundLevel(x, z) : 0),
  },
  onTop('castle', castle),
  onTop('gravel', heap(LIGHTHOUSE[0], LIGHTHOUSE[1], 4.4, 3.3)),
  onTop('gravel', (x, z) => 1.25 - Math.hypot(x + 8.2, z + 0.9) * 0.72),
];

/** Length, height and width of the hull, and how deep it lies when it is empty. */
export const HULL: Vec3 = [8, 1.5, 3.2];
export const DRAUGHT = 0.36;

const WAVE_MAKER = 17.8;
const QUAY_FRONT = QUAY.z - QUAY.thickness / 2;
const KEEL = SEA_LEVEL - DRAUGHT;
const [STERN, BOW] = [BERTH[0] - HULL[0] / 2, BERTH[0] + HULL[0] / 2];

/**
 * The harbour and the open sea. Water leaves out what the land takes up by itself, but not what
 * floats, and what starts inside of the barge would burst out of it.
 */
export const SEA: readonly { readonly min: Vec3; readonly max: Vec3 }[] = [
  { min: [-18, 0, -11], max: [WAVE_MAKER, KEEL, QUAY_FRONT] },
  { min: [-18, KEEL, -11], max: [STERN, SEA_LEVEL, QUAY_FRONT] },
  { min: [BOW, KEEL, -11], max: [WAVE_MAKER, SEA_LEVEL, QUAY_FRONT] },
  { min: [STERN, KEEL, -11], max: [BOW, SEA_LEVEL, BERTH[1] - HULL[2] / 2] },
  { min: [QUAY.to, 0, QUAY_FRONT], max: [WAVE_MAKER, SEA_LEVEL, 11] },
];

export const SEA_VOLUME = SEA.reduce(
  (sum, { min, max }) => sum + (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]),
  0,
);
