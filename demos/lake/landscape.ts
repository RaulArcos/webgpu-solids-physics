import type { Fill, MaterialOptions, TankSize, Vec3 } from 'webgpu-solids-physics';
import { SOILS } from '../excavator/terrain';
import { mix, noise, smoothstep, toRectangle, type Place } from '../island/shapes';

/** All of it is simulated all the time. */
export const TANK: TankSize = { width: 56, height: 7.5, depth: 34 };
export const WATER_LEVEL = 3;
const LAND = 3.45;
const LAKE_BED = 0.35;
/** How deep one can dig before hitting rock, in metres. */
const DIG_DEPTH = 1.3;
/** Metres into the lake over which that gets less, down to nothing. The deep bed is not made of grains. */
const LOOSE_SHORE = 2.5;
/** Metres that the water starts higher, because it then fills the gaps in the shore. */
const SOAKS_IN = 0.3;

/** An oval. */
export const LAKE = { x: 7.5, z: 0, width: 18.5, depth: 14 } as const;
/** A pier of rolled earth, so that the excavator gets close to the cargo boat. */
const PIER = { min: [-16, 3.6], max: [-2.5, 9.2] } as const satisfies Record<string, Place>;
/** Metres that the ground drops per metre from the shore. */
const PIER_SLOPE = 1.8;
const SHORE_SLOPE = 0.5;
const BEACH_SLOPE = 0.13;

/** Metres from the shore, negative in the lake. */
function inland(x: number, z: number): number {
  const [dx, dz] = [(x - LAKE.x) / LAKE.width, (z - LAKE.z) / LAKE.depth];
  return (Math.hypot(dx, dz) - 1) * LAKE.depth + 0.9 * noise(x, z, 9);
}

const isPier = (x: number, z: number) =>
  toRectangle(x, z, PIER.min, PIER.max) < 1.4 && inland(x, z) < 2;

/** Height of the untouched ground in metres above the floor. */
export function groundLevel(x: number, z: number): number {
  const shore = inland(x, z);
  const bumps = 0.07 * noise(x, z, 5) * smoothstep(1, 4, shore);
  const natural =
    shore > 0
      ? Math.min(WATER_LEVEL + shore * BEACH_SLOPE, LAND) + bumps
      : mix(LAKE_BED, WATER_LEVEL, Math.exp((shore * SHORE_SLOPE) / (WATER_LEVEL - LAKE_BED)));
  const pier = LAND - Math.max(toRectangle(x, z, PIER.min, PIER.max), 0) * PIER_SLOPE;
  return Math.max(natural, pier);
}

/** What cannot be dug away, for the layer. */
export function bedrock(x: number, z: number) {
  const share = isPier(x, z) ? 1 : smoothstep(-LOOSE_SHORE, 0, inland(x, z));
  // A layer thinner than a few grains would look like dirt on the rock.
  const loose = share > 0 ? Math.max(DIG_DEPTH * share, 0.5) : 0;
  return { height: groundLevel(x, z) - loose, material: loose > 0 ? materialAt(x, z) : 'lakeBed' };
}

const heap = (material: string, [cx, cz]: Place, radius: number, height: number): Fill => ({
  material,
  // The small gap keeps the ground below from counting as part of it, so all of it is loose.
  base: (x, z) => groundLevel(x, z) + 0.002,
  height: (x, z) => {
    const distance = Math.hypot(x - cx, z - cz) / radius;
    return groundLevel(x, z) + height * (1 - distance - 0.15 * Math.max(1 - distance * 4, 0));
  },
});

/** Fields of one material each. What is left is sand by the lake, and soil. */
const isClay = (x: number, z: number) => z > 9.5 && x < -16;
const isMud = (x: number, z: number) => Math.hypot(x + 10.5, (z + 12.5) * 1.1) < 3.6;

export function materialAt(x: number, z: number): string {
  if (isPier(x, z)) return 'packed';
  if (isMud(x, z)) return 'mud';
  if (inland(x, z) < 4.5 + 0.6 * noise(x, z, 4)) return 'sand';
  return isClay(x, z) ? 'clay' : 'topsoil';
}

const field = (material: string): Fill => ({
  material,
  height: (x, z) => (materialAt(x, z) === material ? groundLevel(x, z) : 0),
});

/** Loose enough to dig with little effort, and to leave tracks in. */
export const LAKE_SOILS: Readonly<Record<string, MaterialOptions>> = {
  topsoil: {
    ...SOILS.topsoil!,
    cohesion: 3000,
    dampCohesion: 3000,
    brittleness: 14,
    healing: 0.2,
  },
  sand: { ...SOILS.sand!, dampCohesion: 700 },
  clay: { ...SOILS.subsoil!, cohesion: 4500, dampCohesion: 4500 },
  mud: SOILS.mud!,
  gravel: SOILS.gravel!,
  /** What the deep bed looks like: sand, as dark as it is when wet. */
  lakeBed: { ...SOILS.sand!, color: '#977f58' },
  packed: {
    base: 'dirt',
    color: '#77695a',
    friction: 45,
    cohesion: 60_000,
    dampCohesion: 60_000,
    brittleness: 0,
    grainSize: 0.03,
  },
};

export const FIELDS = ['packed', 'mud', 'sand', 'clay', 'topsoil'] as const;

export const LAYERS: readonly Fill[] = [
  ...FIELDS.map(field),
  heap('gravel', [-22.5, -13], 3.2, 1.9),
  heap('sand', [-14.5, -5], 3, 1.6),
  heap('topsoil', [-23, 3], 2.8, 1.5),
];

/** Where the machines start, all of them facing the lake. */
export const PLACES = {
  excavator: [-8, 6.4],
  truck: [-15.5, 1.2],
  bulldozer: [-22, -4.5],
  loader: [-21, 7.2],
  roller: [-20.5, -8.8],
} as const satisfies Record<string, Place>;

export const BERTHS = { barge: [-3.8, 1.2], workboat: [5, -6], dinghy: [-1, -3.4] } as const;

export const onGround = ([x, z]: Place): Vec3 => [x, groundLevel(x, z), z];

/** The water at the start. What is taken by soil or by a boat is left out later. */
export const FLOOD: { readonly min: Vec3; readonly max: Vec3 } = {
  min: [-TANK.width / 2, 0, -TANK.depth / 2],
  max: [TANK.width / 2, WATER_LEVEL + SOAKS_IN, TANK.depth / 2],
};

/** m³ up to the level of the water at the start, land included. */
export const VOLUME = TANK.width * TANK.depth * (WATER_LEVEL + SOAKS_IN);
