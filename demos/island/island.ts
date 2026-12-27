import type { Fill, MaterialOptions, TankSize, Vec3 } from 'webgpu-solids-physics';
import { COAST_SOILS } from '../coast/landscape';
import { clamp01, curve, mix, noise, smoothstep, toLine, toRectangle, type Place } from './shapes';

/** Metres of the map. All of it that is land is in here. */
export const MAP = { width: 264, depth: 204 } as const;
/** Sea around it that boats can still reach. */
export const WORLD = { width: 480, depth: 440 } as const;
/** The part around a machine in which everything is simulated. */
export const WINDOW = { width: 28, depth: 20 } as const;
/** The part of the sea around it that waves and wakes run through. */
export const TANK: TankSize = { width: 68, height: 7.5, depth: 60 };

export const SEA_LEVEL = 1.7;
const LAND = 2.5;
/** The ground cannot be higher than this in the tank, so nobody can drive there either. */
const HIGHEST_GROUND = 5.2;

/** Front of the harbour wall, which faces north. */
export const QUAY = { from: -44, to: 28, z: -40, top: LAND } as const;
/** Where the excavator starts, facing east with the boat on its left. */
export const START: Place = [-3.4, -36.4];
export const BERTH: Place = [-2, -42.2];
/** Where the truck waits to be loaded, on the right of the excavator. */
export const TRUCK_START: Place = [-2.5, -30.9];

const MOLE = curve(
  [
    [32, -34],
    [33, -50],
    [31, -66],
    [22, -77],
    [9, -82],
  ],
  false,
);
export const LIGHTHOUSE: Place = [5.5, -82.6];

/** A dry pool behind the beach, and the ditch from there to the sea. */
export const PLUG = { x: 103, z: 8, top: SEA_LEVEL + 0.03 } as const;
export const DITCH_SIDE: Place = [PLUG.x - 2.5, PLUG.z - 4.5];
const POOL = { x: 95.6, z: 8, radius: 3, floor: 0.6 } as const;
const DITCH = { from: 124, to: POOL.x, floor: 0.35, halfWidth: 0.9, slope: 1.15 } as const;

export const QUARRY = { min: [-91, 7], max: [-73, 25], floor: 2.6 } as const;
/** An open pit in the town that wants to be filled. */
export const PIT = { min: [27, -2], max: [38, 4], floor: 0.9 } as const;

export interface Road {
  readonly points: readonly Place[];
  readonly width: number;
  readonly isLoop: boolean;
}

export const RING: Road = {
  width: 7,
  isLoop: true,
  points: curve(
    [
      [-44, -23],
      [-18, -22.5],
      [10, -22.5],
      [44, -24],
      [70, -13],
      [83, 9],
      [77, 36],
      [55, 56],
      [22, 61],
      [-10, 56],
      [-32, 41],
      [-45, 21],
      [-52, 2],
      [-53, -14],
    ],
    true,
  ),
};

export const ROADS: readonly Road[] = [
  RING,
  {
    width: 6.4,
    isLoop: false,
    points: curve(
      [
        [10, -22.5],
        [11, 0],
        [15, 26],
        [22, 61],
      ],
      false,
    ),
  },
  {
    width: 6.4,
    isLoop: false,
    points: curve(
      [
        [-52, 2],
        [-24, 8],
        [12, 10],
        [48, 14],
        [83, 9],
      ],
      false,
    ),
  },
  // To the quarry, to the lighthouse and to the beach in the west.
  {
    width: 6,
    isLoop: false,
    points: curve(
      [
        [-49.5, 9],
        [-60, 14],
        [-74, 16],
      ],
      false,
    ),
  },
  { width: 5, isLoop: false, points: [[31, -24], ...MOLE] },
  {
    width: 6,
    isLoop: false,
    points: curve(
      [
        [-53, -14],
        [-76, -17],
        [-96, -6],
        [-103, 14],
        [-101, 32],
      ],
      false,
    ),
  },
];

/** Metres from the middle of the nearest road, minus half its width. */
export function besideRoad(x: number, z: number, except?: Road): number {
  let nearest = Infinity;
  for (const road of ROADS) {
    if (road === except) continue;
    nearest = Math.min(nearest, toLine(x, z, road.points).distance - road.width / 2);
  }
  return nearest;
}

/** Roughly the metres from the shore, negative at sea. */
function inland(x: number, z: number): number {
  const [px, pz] = [x / 114, (z - 14) / 71];
  const angle = Math.atan2(pz, px);
  const edge =
    1 +
    0.05 * Math.sin(3 * angle + 1) +
    0.035 * Math.sin(5 * angle + 2.3) +
    0.018 * Math.sin(11 * angle);
  return (edge - Math.hypot(px, pz)) * 71;
}

/** The island before anyone built on it. */
function nature(x: number, z: number): number {
  const shore = inland(x, z);
  if (shore < 0) return Math.max(SEA_LEVEL + shore * 0.11, 0);
  const beach = SEA_LEVEL + 0.8 * smoothstep(-2, 12, shore);
  const rolling = 0.5 + 0.45 * noise(x, z, 38) + 0.16 * noise(x, z, 11);
  const bump = (cx: number, cz: number, radius: number, height: number) =>
    height * smoothstep(1, 0.05, Math.hypot(x - cx, z - cz) / radius);
  const mountain =
    bump(-76, 48, 31, 17) + bump(-60, 58, 24, 9) + bump(-91, 27, 21, 8) + bump(14, 75, 13, 3);
  const rocks = 1 + 0.24 * noise(x, z, 8) + 0.1 * noise(x, z, 3);
  return beach + smoothstep(8, 34, shore) * rolling + smoothstep(0, 14, shore) * mountain * rocks;
}

/** Metres between the points of the map. */
const PIXEL = 0.5;
const COLUMNS = MAP.width / PIXEL + 1;
const ROWS = MAP.depth / PIXEL + 1;

/** The island with its roads, as a map of heights. Everything else has edges too sharp for that. */
const heights = surveyIsland();

function surveyIsland(): Float32Array {
  const map = new Float32Array(COLUMNS * ROWS);
  const weights = new Float32Array(COLUMNS * ROWS);
  const levels = new Float32Array(COLUMNS * ROWS);
  const nearest = new Float32Array(COLUMNS * ROWS).fill(1e3);
  const REACH = 11;
  for (const { points, width, isLoop } of ROADS) {
    const raw = points.map(([x, z]) => Math.max(plain(x, z), LAND));
    // Roads do not follow every bump.
    const profile = raw.map((_, i) => {
      let sum = 0;
      let count = 0;
      for (let j = i - 14; j <= i + 14; j++) {
        if (!isLoop && (j < 0 || j >= raw.length)) continue;
        sum += raw[(j + raw.length) % raw.length]!;
        count++;
      }
      return sum / count;
    });
    points.forEach(([x, z], i) => {
      const [column, row] = [(x + MAP.width / 2) / PIXEL, (z + MAP.depth / 2) / PIXEL];
      const reach = REACH / PIXEL;
      for (let r = Math.ceil(row - reach); r <= row + reach; r++) {
        for (let c = Math.ceil(column - reach); c <= column + reach; c++) {
          if (r < 0 || c < 0 || r >= ROWS || c >= COLUMNS) continue;
          const distance = Math.hypot(r - row, c - column) * PIXEL;
          const index = r * COLUMNS + c;
          const weight = 1 / (0.3 + distance ** 2) ** 2;
          weights[index]! += weight;
          levels[index]! += weight * profile[i]!;
          nearest[index] = Math.min(nearest[index]!, distance - width / 2);
        }
      }
    });
  }
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLUMNS; c++) {
      const index = r * COLUMNS + c;
      const natural = plain(c * PIXEL - MAP.width / 2, r * PIXEL - MAP.depth / 2);
      const share = weights[index]! > 0 ? 1 - smoothstep(0.7, 6.5, nearest[index]!) : 0;
      map[index] = share > 0 ? mix(natural, levels[index]! / weights[index]!, share) : natural;
    }
  }
  return map;
}

/** Nature, but level where something is going to stand. */
function plain(x: number, z: number): number {
  const natural = nature(x, z);
  const yard = 1 - smoothstep(0, 12, toRectangle(x, z, [-47, -52], [33, -27]));
  const town = 0.75 * (1 - smoothstep(0, 14, toRectangle(x, z, [-20, -14], [62, 44])));
  const beach = 1 - smoothstep(0, 9, toRectangle(x, z, [90, -4], [102, 20]));
  let height = mix(natural, LAND, yard);
  height = mix(height, 3, town);
  return mix(height, Math.min(natural, 2.05), beach);
}

function onMap(x: number, z: number): number {
  const column = Math.min(Math.max((x + MAP.width / 2) / PIXEL, 0), COLUMNS - 1.001);
  const row = Math.min(Math.max((z + MAP.depth / 2) / PIXEL, 0), ROWS - 1.001);
  const [c, r] = [Math.floor(column), Math.floor(row)];
  const [u, v] = [column - c, row - r];
  const start = r * COLUMNS + c;
  return mix(
    mix(heights[start]!, heights[start + 1]!, u),
    mix(heights[start + COLUMNS]!, heights[start + COLUMNS + 1]!, u),
    v,
  );
}

/** Height of the untouched surface, loose soil included. */
export function surface(x: number, z: number): number {
  let height = onMap(x, z);
  if (z < QUAY.z) {
    // The harbour, with rocks along the ends.
    const aside = Math.max(QUAY.from - x, x - QUAY.to, 0);
    height = Math.min(height, aside * 0.9);
  }
  if (z < -34 && x > -2 && x < 48) {
    const { distance } = toLine(x, z, MOLE);
    const pad = Math.hypot(x - LIGHTHOUSE[0], z - LIGHTHOUSE[1]) - 1.5;
    height = Math.max(height, LAND - Math.max(Math.min(distance, pad) - 3.4, 0) * 0.85);
  }
  if (x < -60 && x > -110 && z > -8 && z < 44) {
    const outside = Math.max(toRectangle(x, z, QUARRY.min, QUARRY.max), 0);
    // Terraces, like where rock is cut away in steps.
    const steps = Math.floor(outside / 3.4);
    const terrace = 2.7 * (steps + smoothstep(0, 0.9, outside - steps * 3.4 - 0.2));
    height = Math.min(height, QUARRY.floor + (outside > 0 ? terrace : 0));
  }
  if (x > 88 && Math.abs(z - PLUG.z) < 14) height = Math.min(height, ditch(x, z, height));
  if (toRectangle(x, z, PIT.min, PIT.max) < 0) height = PIT.floor;
  return height;
}

function ditch(x: number, z: number, land: number): number {
  const along = Math.min(Math.max(x, DITCH.to), DITCH.from);
  const aside = Math.hypot(x - along, z - PLUG.z);
  // Shallow behind the plug, so that it does not take the sea long to fill it.
  const floor = x < PLUG.x ? POOL.floor : DITCH.floor;
  const bed = floor + Math.max(aside - DITCH.halfWidth, 0) * DITCH.slope;
  const radius = Math.hypot(x - POOL.x, z - POOL.z);
  const pool = POOL.floor + Math.max(radius - POOL.radius, 0) * DITCH.slope;
  const plug = PLUG.top - Math.abs(x - PLUG.x) * 0.62;
  return Math.min(land, Math.max(Math.min(bed, pool), Math.min(plug, land)));
}

/** Where the ground is loose, and how deep. Everywhere else it is as hard as rock. */
interface Site {
  readonly material: string;
  readonly min: Place;
  readonly max: Place;
  readonly depth: number;
}

export const SITES: readonly Site[] = [
  { material: 'topsoil', min: [-0.8, -39.2], max: [13.5, -32.4], depth: 1.25 },
  { material: 'gravel', min: QUARRY.min, max: QUARRY.max, depth: 0.85 },
  { material: 'sand', min: [90, 0.6], max: [113, 15.4], depth: 1.15 },
];

/** Metres from the edge of a site over which it gets as deep as it is. */
const SITE_EDGE = 1.1;

export function siteAt(x: number, z: number): Site | undefined {
  return SITES.find(({ min, max }) => x > min[0] && x < max[0] && z > min[1] && z < max[1]);
}

/** Hard standing for the machine that opens the ditch. */
const isPad = (x: number, z: number) =>
  Math.max(1 - Math.hypot(x - DITCH_SIDE[0], z - DITCH_SIDE[1]) / 2.6, 0);

/** Height of what nobody can dig into. */
export function bedrock(x: number, z: number): number {
  const top = surface(x, z);
  const site = siteAt(x, z);
  let depth = 0;
  if (site) {
    const inside = -toRectangle(x, z, site.min, site.max);
    depth = site.depth * smoothstep(0, SITE_EDGE, inside);
    if (site.material === 'sand') depth *= 1 - smoothstep(0, 0.35, isPad(x, z));
  }
  return Math.min(Math.max(top - depth, 0), HIGHEST_GROUND);
}

/** How the sea sees it: the pool behind the beach is not part of it, however deep it is. */
export function coastline(x: number, z: number): number {
  if (x < PLUG.x && x > 88 && Math.abs(z - PLUG.z) < 12) return Math.max(surface(x, z), 2.4);
  if (x > PIT.min[0] && x < PIT.max[0] && z > PIT.min[1] && z < PIT.max[1]) return LAND;
  return surface(x, z);
}

/** Share of the waves from the open sea that get to a place. */
export function exposure(x: number, z: number): number {
  const shallow = smoothstep(0.15, 1.5, SEA_LEVEL - coastline(x, z));
  const harbour = smoothstep(0, 14, Math.min(x + 58, 38 - x, z + 88, -30 - z));
  return shallow * (1 - 0.97 * harbour);
}

/** A round heap on top of the ground. */
function heap(material: string, [cx, cz]: Place, radius: number, height: number): Fill {
  return {
    material,
    area: { min: [cx - radius, cz - radius], max: [cx + radius, cz + radius] },
    base: (x, z) => surface(x, z),
    height: (x, z) => {
      const distance = Math.hypot(x - cx, z - cz) / radius;
      const round = height * (1 - distance) - 0.12 * height * clamp01(1 - distance * 4);
      return surface(x, z) + round;
    },
  };
}

export const ISLAND_SOILS: Readonly<Record<string, MaterialOptions>> = {
  topsoil: COAST_SOILS.topsoil!,
  sand: COAST_SOILS.sand!,
  gravel: COAST_SOILS.gravel!,
};

export const LAYERS: readonly Fill[] = [
  ...SITES.map(({ material, min, max }) => ({
    material,
    area: { min, max },
    base: bedrock,
    height: surface,
  })),
  heap('gravel', [10, -35.6], 2.6, 1.5),
  heap('gravel', [-86, 20], 4.2, 2.4),
  heap('sand', [-79, 11.5], 3.4, 2),
];

/** World position on the surface. */
export const onSurface = ([x, z]: Place): Vec3 => [x, surface(x, z), z];
