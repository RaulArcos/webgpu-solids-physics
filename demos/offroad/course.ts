import type { MaterialOptions, Vec3 } from 'webgpu-solids-physics';
import type { TerrainPoint } from 'webgpu-solids-physics/water';
import { COAST_SOILS } from '../coast/landscape';
import {
  createRandom,
  curve,
  mix,
  noise,
  smoothstep,
  toRectangle,
  type Place,
} from '../shared/shapes';
import { Lap } from './lap';
import type { Level } from './level';
import { bowl, kicker, landing, Ramps, runout } from './ramps';
import { LAND_SOILS } from './soils';

/** Metres of all of it. Around the island there is sea for ships of any size. */
const WORLD = { width: 420, depth: 380 } as const;
const HEIGHT = 10.1;
/** Deep enough that the keel of any boat stays well off the ground. */
const SEA_LEVEL = 2.3;
const DEPTH = 1.6;
const LAND = SEA_LEVEL + 1.3;

const SOILS: Readonly<Record<string, MaterialOptions>> = {
  topsoil: LAND_SOILS.topsoil!,
  sand: LAND_SOILS.sand!,
  gravel: LAND_SOILS.gravel!,
  mud: LAND_SOILS.mud!,
  packed: { ...COAST_SOILS.packed!, color: '#8a7155' },
  rock: {
    base: 'gravel',
    color: '#8d8a83',
    variation: 0.3,
    cohesion: 90_000,
    dampCohesion: 90_000,
  },
  grass: LAND_SOILS.grass!,
  asphalt: LAND_SOILS.asphalt!,
};

/** Of both fords, above the sea: wheels still go through, and boats float over. */
const FORD = -1.35;
/** The course: x, z and metres above the sea, in the order one drives. It starts with a road and goes on as a dirt track. */
const ROAD_END = 8;
const STATIONS: readonly (readonly [x: number, z: number, height: number])[] = [
  [-56, 64, 1.3],
  [-16, 68, 1.3],
  [6, 69, 1.2],
  // Where the river goes over the road.
  [31, 67, FORD],
  [54, 60, 1.5],
  [70, 47, 2],
  [82, 21, 2.9],
  [74, -11, 3.9],
  [50, -26, 5],
  // Over the hill.
  [27, -10, 6.4],
  [6, -19, 5.1],
  [-3, -42, 2.8],
  [-24, -58, 1.4],
  [-51, -57, 1],
  // Through the arm of the sea.
  [-69, -36, FORD],
  [-81, -11, 1.1],
  [-84, 21, 1.6],
  [-78, 50, 1.3],
];
const ROAD_WIDTH = 8;
const TRACK_WIDTH = 6.5;

type Line = readonly (readonly [x: number, z: number, height: number])[];
const aboveFloor = (line: Line): Line => line.map(([x, z, height]) => [x, z, SEA_LEVEL + height]);

const LOOP = aboveFloor(curve(STATIONS, true));
/** The middle of it, from the start line around to it again. */
export const COURSE: readonly Place[] = LOOP.map(([x, z]) => [x, z]);
/** The road also goes on for a while behind the start. */
const ROAD = aboveFloor(
  curve([STATIONS.at(-1)!, ...STATIONS.slice(0, ROAD_END), STATIONS[ROAD_END]!], false),
).filter(([x, z]) => !(x > 70 && z < -13) && (x > 0 || z > 50) && z > -16);

interface Found {
  readonly distance: number;
  readonly height: number;
}

const keyOf = (i: number, j: number) => i * 1000 + j;

/** Looks up which points of a line are near a place, since the ground is asked for at many of them. */
class Near {
  static readonly #cell = 10;
  readonly #cells = new Map<number, number[]>();
  /** The ground asks for the same place a few times in a row. */
  #last = { x: NaN, z: NaN, found: null as Found | null };

  /** `reach` is how many metres from the line it is found. */
  constructor(
    readonly line: readonly (readonly [number, number, number])[],
    readonly reach: number,
  ) {
    const span = Math.ceil(reach / Near.#cell);
    line.forEach(([x, z], index) => {
      const [i, j] = [Math.floor(x / Near.#cell), Math.floor(z / Near.#cell)];
      for (let di = -span; di <= span; di++) {
        for (let dj = -span; dj <= span; dj++) {
          const key = keyOf(i + di, j + dj);
          const cell = this.#cells.get(key);
          if (cell) cell.push(index);
          else this.#cells.set(key, [index]);
        }
      }
    });
  }

  /** Metres to the line, and its height there. */
  at(x: number, z: number): Found | null {
    if (this.#last.x !== x || this.#last.z !== z) this.#last = { x, z, found: this.#find(x, z) };
    return this.#last.found;
  }

  #find(x: number, z: number): Found | null {
    const cell = this.#cells.get(keyOf(Math.floor(x / Near.#cell), Math.floor(z / Near.#cell)));
    if (!cell) return null;
    let nearest = Infinity;
    let height = 0;
    for (const index of cell) {
      const a = this.line[index]!;
      const b = this.line[index + 1];
      if (!b) continue;
      const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
      const squared = dx * dx + dz * dz;
      if (squared > 9) continue;
      const t = squared > 0 ? ((x - a[0]) * dx + (z - a[1]) * dz) / squared : 0;
      const share = Math.min(Math.max(t, 0), 1);
      const distance = Math.hypot(x - a[0] - dx * share, z - a[1] - dz * share);
      if (distance < nearest) {
        nearest = distance;
        height = mix(a[2], b[2], share);
      }
    }
    return nearest < this.reach ? { distance: nearest, height } : null;
  }
}

const COURSE_REACH = 26;
const track = new Near(LOOP, COURSE_REACH);
const road = new Near(ROAD, COURSE_REACH);

/**
 * An arm of the sea in the west that ends in a lake, and the river from there to the sea in the south: wide enough
 * to race a boat all the way through the island.
 */
/** Further away, their banks are higher than any hill. */
const BANK_REACH = 45;
const inlet = new Near(
  curve(
    [
      [-215, -66, 0],
      [-96, -45, 0],
      [-69, -36, 0],
      [-48, -28, 0],
      [-32, -18, 0],
    ],
    false,
  ),
  BANK_REACH,
);
const river = new Near(
  curve(
    [
      [-28, -14, 0],
      [-9, -3, 0],
      [12, 5, 0],
      [23, 20, 0],
      [27, 42, 0],
      [31, 67, 0],
      [38, 90, 0],
      [52, 195, 0],
    ],
    false,
  ),
  BANK_REACH,
);
const LAKE = { x: -27, z: -15, radius: 23 } as const;
/** Metres from the middle of an arm to its banks. */
const ARM = { inlet: 12, river: 10 } as const;
/** Height of the ground below them. */
const RIVERBED = 0.12;

/** Metres from the water on the island, negative in it. */
const toInlet = (x: number, z: number) =>
  Math.min(
    (inlet.at(x, z)?.distance ?? Infinity) - ARM.inlet - 1.2 * noise(x, z, 8),
    (river.at(x, z)?.distance ?? Infinity) - ARM.river - 1.2 * noise(x, z, 8),
    Math.hypot(x - LAKE.x, z - LAKE.z) - LAKE.radius,
  );

/** Roughly the metres from the shore of the island, negative at sea. */
function inland(x: number, z: number): number {
  const corner = 56;
  const px = Math.abs(x) - 102 + corner;
  const pz = Math.abs(z) - 87 + corner;
  const outside =
    Math.hypot(Math.max(px, 0), Math.max(pz, 0)) + Math.min(Math.max(px, pz), 0) - corner;
  return 5 * noise(x, z, 40) + 2 * noise(x, z, 14) - outside;
}

/** A place with obstacles or with other ground. */
interface Field {
  readonly material?: string;
  readonly min: Place;
  readonly max: Place;
  /** Metres that are added to the ground. */
  readonly relief: (x: number, z: number) => number;
}

/** Up slowly along x, flat, and down again: `size` metres high. */
function table(x: number, from: number, up: number, flat: number, down: number, size: number) {
  if (x < from || x > from + up + flat + down) return 0;
  return size * Math.min((x - from) / up, (from + up + flat + down - x) / down, 1);
}

const stones = (() => {
  const random = createRandom(7);
  return Array.from({ length: 34 }, () => ({
    x: mix(-59, -37, random()),
    z: mix(14.5, 25.5, random()),
    radius: mix(0.7, 1.5, random()),
    height: mix(0.12, 0.42, random()),
  }));
})();

const FIELDS: Readonly<Record<string, Field>> = {
  jumps: {
    material: 'packed',
    min: [-60, 41],
    max: [15, 48.5],
    relief: (x) => table(x, -47, 7, 3, 9, 0.7) + table(x, -18, 10, 0.5, 14, 1.35),
  },
  // To pick up speed for the jump over the river.
  runway: {
    material: 'packed',
    min: [-60, 50.5],
    max: [-4, 57.5],
    relief: () => 0,
  },
  stunts: {
    material: 'packed',
    min: [10, -76],
    max: [64, -43],
    relief: () => 0,
  },
  washboard: {
    material: 'packed',
    min: [-61, 31],
    max: [-31, 37.5],
    relief: (x) => 0.08 * (1 - Math.cos((2 * Math.PI * x) / 2.6)),
  },
  // Lifts one wheel after the other.
  humps: {
    material: 'packed',
    min: [-24, 31],
    max: [7, 37.5],
    relief: (x, z) => 0.24 * (1 + Math.sin((2 * Math.PI * x) / 6 + (z > 34.25 ? Math.PI : 0))),
  },
  rocks: {
    material: 'rock',
    min: [-61, 13],
    max: [-35, 27],
    relief: (x, z) =>
      stones.reduce(
        (top, stone) =>
          Math.max(
            top,
            stone.height * smoothstep(1, 0.35, Math.hypot(x - stone.x, z - stone.z) / stone.radius),
          ),
        0,
      ),
  },
  mud: {
    material: 'mud',
    min: [-27, 13],
    max: [3, 27],
    relief: (x, z) => -0.4 + 0.15 * noise(x, z, 6),
  },
  dunes: {
    material: 'sand',
    min: [-73, -13],
    max: [-45, 8],
    relief: (x, z) => 0.7 + 1.1 * noise(x + 0.4 * z, z * 0.7, 12),
  },
  works: {
    material: 'gravel',
    min: [40, 21],
    max: [68, 39],
    relief: (x, z) => 1.8 * smoothstep(1, 0.1, Math.hypot(x - 59, z - 30) / 8),
  },
};

/** Of the halfpipe and of the wall at the end of the stunts: 60 degrees at the top. */
const PIPE = bowl(4, 3.5);
const WALL = bowl(5, 4.5);
const PIPE_WIDTH = 13;

const RAMPS = new Ramps(
  [
    // Over the river, and down again on the other side.
    { min: [-4.5, 51], max: [15.5, 57], rise: kicker(20, 2.3) },
    { min: [41, 49.5], max: [57, 58.5], rise: runout(16, 1.9, 0.42) },
    // The same, but small and over dry ground.
    { min: [22, -51.5], max: [28.5, -46.5], rise: kicker(6.5, 1.2) },
    { min: [36, -52], max: [45, -46], rise: landing(9, 1.1) },
    // A halfpipe, four metres wide at its bottom.
    {
      min: [18, -72],
      max: [46, -72 + PIPE_WIDTH],
      rise: (_, across) => PIPE(Math.abs(across - PIPE_WIDTH / 2) - 2),
    },
    // A wall to turn around on.
    { min: [55, -73], max: [61.5, -46], rise: (along) => WALL(along - 1) },
  ],
  LAND,
);

function fieldAt(x: number, z: number): Field | undefined {
  return Object.values(FIELDS).find(
    ({ min, max }) => x > min[0] && x < max[0] && z > min[1] && z < max[1],
  );
}

const HILL = { x: 30, z: -14, radius: 42, height: 4.9 } as const;

/** Metres that the ground goes down for each one out to sea. */
const SHORE_SLOPE = 0.16;

/** Without the course and the fields. */
function nature(x: number, z: number): number {
  const shore = inland(x, z);
  // The banks go down to the water, and on below it.
  const away = toInlet(x, z);
  const bank = Math.max(SEA_LEVEL + 0.12 + away * (away < 0 ? 0.42 : 0.26), RIVERBED);
  if (shore < 0) return Math.max(Math.min(SEA_LEVEL + shore * SHORE_SLOPE, bank), 0.08);
  const hill =
    HILL.height * smoothstep(1, 0.05, Math.hypot(x - HILL.x, (z - HILL.z) * 1.1) / HILL.radius);
  const rough = 0.14 * noise(x, z, 9) + (0.35 + 0.08 * hill) * noise(x, z, 26);
  const level = mix(SEA_LEVEL, LAND + hill + rough, smoothstep(-3, 16, shore));
  return Math.min(level, bank);
}

function surface(x: number, z: number): number {
  const wood = RAMPS.heightAt(x, z);
  if (wood !== null) return wood;
  let height = nature(x, z);
  const field = fieldAt(x, z);
  if (field) {
    const inside = -toRectangle(x, z, field.min, field.max);
    height = mix(height, LAND + field.relief(x, z), smoothstep(0, 2.5, inside));
  }
  const course = track.at(x, z);
  if (!course) return height;
  // Worn by those who came before, but not where it is paved.
  const paved = road.at(x, z)?.distance ?? Infinity;
  const worn = smoothstep(ROAD_WIDTH, ROAD_WIDTH + 12, paved) * 0.13 * noise(x, z, 5);
  const half = mix(ROAD_WIDTH, TRACK_WIDTH, smoothstep(ROAD_WIDTH, COURSE_REACH, paved)) / 2;
  const gap = Math.max(course.distance - half, 0);
  return mix(course.height + worn, height, smoothstep(0.3, 13, gap));
}

function terrainAt(x: number, z: number): TerrainPoint {
  const height = surface(x, z);
  const gap = (road.at(x, z)?.distance ?? Infinity) - ROAD_WIDTH / 2;
  const isTrack = (track.at(x, z)?.distance ?? Infinity) < TRACK_WIDTH / 2 + 0.4 * noise(x, z, 3);
  const isShore = height < SEA_LEVEL + 0.5 + 0.12 * noise(x, z, 5);
  const field = fieldAt(x, z);
  const isWood = RAMPS.heightAt(x, z) !== null;
  const own = isTrack || isWood ? 'packed' : field?.material;
  const material = own ?? (isShore ? 'sand' : 'topsoil');
  return {
    height,
    bed: gap < 0 || isWood ? height : Math.max(height - DEPTH, 0),
    material,
    cover: own || isShore ? material : 'grass',
    ...(gap < COURSE_REACH && { toPavement: gap }),
    exposure: exposure(x, z),
  };
}

const exposure = (x: number, z: number) => smoothstep(1, -12, inland(x, z));

/** A buggy and a truck on roads, dirt and rocks, over a hill and through the water. */
export const OFFROAD: Level = {
  world: WORLD,
  height: HEIGHT,
  seaLevel: SEA_LEVEL,
  depth: DEPTH,
  soils: SOILS,
  surface,
  terrainAt,
  exposure,
  places: {
    startLine: [[-61, 63], [-61, 63], 0],
    jumps: [[-57, 44.7], [-57, 44.7], 0],
    washboard: [[-64, 34.2], [-64, 34.2], 0],
    humps: [[-28, 34.2], [-28, 34.2], 0],
    rocks: [[-65, 20], [-65, 20], 0],
    mud: [[-31, 20], [-31, 20], 0],
    dunes: [[-76, -2], [-76, -2], 0],
    hill: [[77, -3], [77, -3], (100 * Math.PI) / 180],
    ford: [[-56, -52], [-56, -52], (218 * Math.PI) / 180],
    roadFord: [[8, 69], [8, 69], 0],
    riverJump: [[-50, 54], [-50, 54], 0],
    stunts: [[13, -49], [13, -49], 0],
    halfpipe: [[13.5, -65.5], [13.5, -65.5], 0],
    works: [[42, 30], [42, 30], 0],
  },
  lineUp: {
    buggy: [-61, 63],
    racer: [-61, 66.5],
    truck: [-71, 58],
    excavator: [51, 24],
    bulldozer: [45, 27],
    loader: [45, 32],
    roller: [51, 36],
  },
  beside: {},
  berths: { dinghy: [-28, -16], workboat: [0, 108], catamaran: [-26, 126] },
  models: RAMPS.models,
  first: 'buggy',
  overview: { target: [0, 0], zoom: 0.25 },
  startLap: () => new Lap(COURSE),
};

/** World position on the surface. */
export const onCourse = ([x, z]: Place): Vec3 => [x, surface(x, z), z];
