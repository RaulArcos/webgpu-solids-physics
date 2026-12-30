import type { MaterialOptions, Vec3 } from 'webgpu-solids-physics';
import type { TerrainPoint } from 'webgpu-solids-physics/water';
import { COAST_SOILS } from '../coast/landscape';
import {
  createRandom,
  curve,
  mix,
  noise,
  smoothstep,
  toLine,
  toRectangle,
  type Place,
} from '../island/shapes';
import { Lap } from '../testzone/lap';
import type { Level } from '../testzone/level';
import { ZONE_SOILS } from '../testzone/zone';

const WORLD = { width: 310, depth: 270 } as const;
const HEIGHT = 9.5;
const SEA_LEVEL = 1.7;
const DEPTH = 1.6;
const LAND = 3;

const SOILS: Readonly<Record<string, MaterialOptions>> = {
  topsoil: ZONE_SOILS.topsoil!,
  sand: ZONE_SOILS.sand!,
  gravel: ZONE_SOILS.gravel!,
  mud: ZONE_SOILS.mud!,
  packed: { ...COAST_SOILS.packed!, color: '#8a7155' },
  rock: {
    base: 'gravel',
    color: '#8d8a83',
    variation: 0.3,
    cohesion: 90_000,
    dampCohesion: 90_000,
  },
  grass: ZONE_SOILS.grass!,
  asphalt: ZONE_SOILS.asphalt!,
};

/** The course: x, z and height, in the order one drives. It starts with a road and goes on as a dirt track. */
const ROAD_END = 6;
const STATIONS: readonly (readonly [x: number, z: number, height: number])[] = [
  [-70, 80, 3],
  [-20, 85, 3],
  [40, 82, 3.2],
  [86, 64, 3.7],
  [103, 26, 4.6],
  [92, -14, 5.6],
  [62, -32, 6.7],
  // Over the hill.
  [34, -12, 8.1],
  [8, -24, 6.8],
  [-4, -52, 4.5],
  [-30, -73, 3.1],
  [-64, -71, 2.7],
  // Through the water.
  [-86, -45, 1.32],
  [-101, -14, 2.8],
  [-105, 26, 3.3],
  [-98, 62, 3],
];
const ROAD_WIDTH = 8;
const TRACK_WIDTH = 6.5;

const LOOP = curve(STATIONS, true);
/** The middle of it, from the start line around to it again. */
export const COURSE: readonly Place[] = LOOP.map(([x, z]) => [x, z]);
/** The road also goes on for a while behind the start. */
const ROAD = [
  ...curve([STATIONS.at(-1)!, ...STATIONS.slice(0, ROAD_END), STATIONS[ROAD_END]!], false),
].filter(([x, z]) => !(x > 88 && z < -16) && (x > 0 || z > 63) && z > -20);

interface Found {
  readonly distance: number;
  readonly height: number;
}

const keyOf = (i: number, j: number) => i * 1000 + j;

/** Looks up which points of a line are near a place, since the ground is asked for at many of them. */
class Near {
  static readonly #cell = 10;
  /** Metres from the line up to which it is found. */
  static readonly reach = 26;
  readonly #cells = new Map<number, number[]>();
  /** The ground asks for the same place a few times in a row. */
  #last = { x: NaN, z: NaN, found: null as Found | null };

  constructor(readonly line: readonly (readonly [number, number, number])[]) {
    const span = Math.ceil(Near.reach / Near.#cell);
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
    return nearest < Near.reach ? { distance: nearest, height } : null;
  }
}

const track = new Near(LOOP);
const road = new Near(ROAD);

/** An arm of the sea that the track goes through, and the pond at its end. */
const INLET: readonly Place[] = curve(
  [
    [-160, -66],
    [-120, -56],
    [-86, -45],
    [-62, -36],
    [-44, -26],
  ],
  false,
);
const POND = { x: -36, z: -20, radius: 15 } as const;

/** Metres from the water of the inlet, negative in it. */
const toInlet = (x: number, z: number) =>
  Math.min(
    // Nowhere else does it matter how far away it is.
    x > 20 || z > 30 ? Infinity : toLine(x, z, INLET).distance - 7 - 1.2 * noise(x, z, 8),
    Math.hypot(x - POND.x, z - POND.z) - POND.radius,
  );

/** Roughly the metres from the shore of the island, negative at sea. */
function inland(x: number, z: number): number {
  const corner = 70;
  const px = Math.abs(x) - 128 + corner;
  const pz = Math.abs(z) - 108 + corner;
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
  return Array.from({ length: 46 }, () => ({
    x: mix(-74, -46, random()),
    z: mix(18, 32, random()),
    radius: mix(0.7, 1.5, random()),
    height: mix(0.12, 0.42, random()),
  }));
})();

const FIELDS: Readonly<Record<string, Field>> = {
  jumps: {
    material: 'packed',
    min: [-72, 52],
    max: [26, 60],
    relief: (x) => table(x, -58, 7, 3, 9, 0.7) + table(x, -22, 10, 0.5, 14, 1.35),
  },
  washboard: {
    material: 'packed',
    min: [-76, 40],
    max: [-38, 47],
    relief: (x) => 0.08 * (1 - Math.cos((2 * Math.PI * x) / 2.6)),
  },
  // Lifts one wheel after the other.
  humps: {
    material: 'packed',
    min: [-28, 40],
    max: [8, 47],
    relief: (x, z) => 0.24 * (1 + Math.sin((2 * Math.PI * x) / 6 + (z > 43.5 ? Math.PI : 0))),
  },
  rocks: {
    material: 'rock',
    min: [-76, 16],
    max: [-44, 34],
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
    min: [-32, 16],
    max: [4, 32],
    relief: (x, z) => -0.4 + 0.15 * noise(x, z, 6),
  },
  dunes: {
    material: 'sand',
    min: [-90, -16],
    max: [-52, 10],
    relief: (x, z) => 0.7 + 1.1 * noise(x + 0.4 * z, z * 0.7, 12),
  },
  works: {
    material: 'gravel',
    min: [46, 28],
    max: [82, 48],
    relief: (x, z) => 1.8 * smoothstep(1, 0.1, Math.hypot(x - 72, z - 38) / 8),
  },
};

function fieldAt(x: number, z: number): Field | undefined {
  return Object.values(FIELDS).find(
    ({ min, max }) => x > min[0] && x < max[0] && z > min[1] && z < max[1],
  );
}

const HILL = { x: 38, z: -18, radius: 52, height: 4.9 } as const;

/** Without the course and the fields. */
function nature(x: number, z: number): number {
  const shore = inland(x, z);
  // The banks go down to the water of the inlet, and on below it.
  const bank = Math.max(SEA_LEVEL + 0.12 + toInlet(x, z) * 0.26, 0.25);
  if (shore < 0) return Math.max(Math.min(SEA_LEVEL + shore * 0.09, bank), 0.08);
  const hill =
    HILL.height * smoothstep(1, 0.05, Math.hypot(x - HILL.x, (z - HILL.z) * 1.1) / HILL.radius);
  const rough = 0.14 * noise(x, z, 9) + (0.35 + 0.08 * hill) * noise(x, z, 26);
  const level = mix(SEA_LEVEL, LAND + hill + rough, smoothstep(-3, 16, shore));
  return Math.min(level, bank);
}

function surface(x: number, z: number): number {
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
  const half = mix(ROAD_WIDTH, TRACK_WIDTH, smoothstep(ROAD_WIDTH, Near.reach, paved)) / 2;
  const gap = Math.max(course.distance - half, 0);
  return mix(course.height + worn, height, smoothstep(0.3, 13, gap));
}

function terrainAt(x: number, z: number): TerrainPoint {
  const height = surface(x, z);
  const gap = (road.at(x, z)?.distance ?? Infinity) - ROAD_WIDTH / 2;
  const isTrack = (track.at(x, z)?.distance ?? Infinity) < TRACK_WIDTH / 2 + 0.4 * noise(x, z, 3);
  const isShore = height < SEA_LEVEL + 0.5 + 0.12 * noise(x, z, 5);
  const field = fieldAt(x, z);
  const own = isTrack ? 'packed' : field?.material;
  const material = own ?? (isShore ? 'sand' : 'topsoil');
  return {
    height,
    bed: gap < 0 ? height : Math.max(height - DEPTH, 0),
    material,
    cover: own || isShore ? material : 'grass',
    ...(gap < Near.reach && { toPavement: gap }),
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
    startLine: [[-77, 80], [-77, 80], 0],
    jumps: [[-68, 56], [-68, 56], 0],
    washboard: [[-79, 43.5], [-79, 43.5], 0],
    humps: [[-32, 43.5], [-32, 43.5], 0],
    rocks: [[-80, 25], [-80, 25], 0],
    mud: [[-37, 24], [-37, 24], 0],
    dunes: [[-94, -3], [-94, -3], 0],
    hill: [[96, -4], [96, -4], (100 * Math.PI) / 180],
    ford: [[-70, -65], [-70, -65], (218 * Math.PI) / 180],
    works: [[48, 38], [48, 38], 0],
  },
  lineUp: {
    buggy: [-77, 80],
    truck: [-88, 78],
    excavator: [60, 32],
    bulldozer: [52, 36],
    loader: [52, 41],
    roller: [60, 45],
  },
  beside: {},
  berths: { dinghy: [-36, -18], workboat: [0, 131] },
  first: 'buggy',
  overview: { target: [0, 0], zoom: 0.24 },
  startLap: () => new Lap(COURSE),
};

/** World position on the surface. */
export const onCourse = ([x, z]: Place): Vec3 => [x, surface(x, z), z];
