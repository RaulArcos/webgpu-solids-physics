import type { MaterialOptions, Vec3 } from 'webgpu-solids-physics';
import type { TerrainPoint } from 'webgpu-solids-physics/water';
import { COAST_SOILS } from '../coast/landscape';
import { SOILS } from '../excavator/terrain';
import { mix, noise, smoothstep, toRectangle, type Place } from '../island/shapes';
import type { Level } from './level';
import { SHIPS, type ShipName } from './ships';

/** Metres of the whole zone, of which more than half is sea. */
export const WORLD = { width: 440, depth: 400 } as const;
export const SEA_LEVEL = 1.7;
/** Metres that anybody can dig down, wherever they are. */
export const DEPTH = 1.9;
const LAND = 2.75;

export const ZONE_SOILS: Readonly<Record<string, MaterialOptions>> = {
  topsoil: COAST_SOILS.topsoil!,
  sand: COAST_SOILS.sand!,
  gravel: COAST_SOILS.gravel!,
  // As strong as they are at full size, or nothing could drive there.
  clay: { base: 'clay', cohesion: 9000, dampCohesion: 9000, brittleness: 8, healing: 0.5 },
  mud: SOILS.mud!,
  snow: { base: 'snow', color: '#e3e8ee', cohesion: 2000, dampCohesion: 2500 },
  // Only what the land looks like until somebody drives or digs there.
  grass: { base: 'dirt', color: '#76853f', variation: 0.5, grainSize: 0.03 },
  asphalt: { base: 'gravel', color: '#4b4d50', variation: 0.35, grainSize: 0.012 },
};

/** Fields of one material each, between the roads. */
interface Field {
  readonly material: string;
  readonly min: Place;
  readonly max: Place;
  /** Metres that heaps, dunes and furrows add to the level ground. */
  readonly relief: (x: number, z: number) => number;
}

const heap = (x: number, z: number, [cx, cz]: Place, radius: number, height: number) =>
  height * smoothstep(1, 0.1, Math.hypot(x - cx, z - cz) / radius);

const FIELDS: readonly Field[] = [
  {
    material: 'sand',
    min: [-123, 4],
    max: [-50, 54],
    relief: (x, z) => 0.55 + 0.75 * noise(x + 0.4 * z, z * 0.6, 15) + 0.1 * noise(x, z, 4),
  },
  {
    material: 'topsoil',
    min: [-36, 4],
    max: [36, 54],
    // Heaps in a row, and a track with bumps to drive over.
    relief: (x, z) =>
      heap(x, z, [-22, 42], 8, 1.7) +
      heap(x, z, [-4, 44], 7, 1.4) +
      heap(x, z, [13, 42], 8, 1.7) +
      (x > 2 && x < 32 && z > 10 && z < 20 ? 0.16 + 0.16 * Math.sin(x * 1.5) : 0),
  },
  {
    material: 'gravel',
    min: [50, 4],
    max: [123, 54],
    relief: (x, z) =>
      heap(x, z, [70, 40], 9, 1.8) +
      heap(x, z, [88, 43], 8, 1.5) +
      heap(x, z, [106, 39], 9, 1.8) +
      0.08 * noise(x, z, 6),
  },
  {
    material: 'clay',
    min: [-123, 70],
    max: [-89, 120],
    relief: (x, z) => 0.3 * noise(x, z, 12) + heap(x, z, [-106, 106], 10, 1.5),
  },
  {
    material: 'mud',
    min: [-84, 70],
    max: [-50, 120],
    relief: (x, z) => -0.25 + 0.12 * noise(x, z, 7),
  },
  {
    material: 'snow',
    min: [-36, 70],
    max: [36, 120],
    relief: (x, z) => 0.2 * noise(x, z, 10) + heap(x, z, [6, 100], 20, 1.75),
  },
];

/** A lake in the last field, as high as the sea. Only somebody who digs a canal can join the two. */
const LAKE = { x: 87, z: 95, width: 27, depth: 17 } as const;

/** Front of the quay, which faces north. */
const QUAY = { min: [-14, -42], max: [62, -27] } as const satisfies Record<string, Place>;
export const BERTH: Place = [20, -44.2];

/** Metres to the middle of a road from `from` to `to`. */
function toRoad(x: number, z: number, [ax, az]: Place, [bx, bz]: Place): number {
  const [dx, dz] = [bx - ax, bz - az];
  const t = Math.min(Math.max(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0), 1);
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
}

/** Outside of a rectangle around [cx, cz] with round corners, negative inside. */
function toRound(x: number, z: number, [cx, cz]: Place, [w, d]: Place, radius: number): number {
  const px = Math.abs(x - cx) - w + radius;
  const pz = Math.abs(z - cz) - d + radius;
  return Math.hypot(Math.max(px, 0), Math.max(pz, 0)) + Math.min(Math.max(px, pz), 0) - radius;
}

const RING = { center: [0, 62], half: [130, 66], corner: 24, width: 8 } as const satisfies Record<
  string,
  Place | number
>;
const STREETS: readonly { readonly from: Place; readonly to: Place; readonly width: number }[] = [
  { from: [-130, 62], to: [130, 62], width: 7 },
  { from: [-43, -4], to: [-43, 128], width: 7 },
  { from: [43, -4], to: [43, 128], width: 7 },
  // To the quay, and down to the beach in the bay.
  { from: [24, -4], to: [24, -30], width: 9 },
  { from: [-95, -4], to: [-95, -9.5], width: 7 },
];

/** Metres to the nearest pavement, negative on it. */
function toPavement(x: number, z: number): number {
  const ring = Math.abs(toRound(x, z, RING.center, RING.half, RING.corner)) - RING.width / 2;
  // The wall of the quay is made of the same, so it goes on a little over the edge.
  const quay = toRectangle(x, z, [QUAY.min[0], QUAY.min[1] - 0.8], QUAY.max);
  let nearest = Math.min(ring, quay);
  for (const { from, to, width } of STREETS) {
    nearest = Math.min(nearest, toRoad(x, z, from, to) - width / 2);
  }
  return nearest;
}

/** Roughly the metres from the shore, negative at sea. */
function inland(x: number, z: number): number {
  const rugged = 6 * noise(x, z, 46) + 2 * noise(x, z, 15);
  const shore = rugged - toRound(x, z, [0, 60], [172, 95], 60);
  const bay = Math.hypot(x + 95, (z + 47) * 1.05) - 35 + 0.3 * rugged;
  const bank = 13 - Math.hypot((x - 120) * 0.6, z + 112) + 0.5 * rugged;
  return Math.max(Math.min(shore, bay), bank);
}

const toLake = (x: number, z: number) =>
  (Math.hypot((x - LAKE.x) / LAKE.width, (z - LAKE.z) / LAKE.depth) - 1) * LAKE.depth +
  0.8 * noise(x, z, 9);

/** The sea gets deeper more and more slowly, and its bed stays just above the floor of the tank. */
function softened(height: number): number {
  const [lowest, bend] = [0.06, 0.45];
  if (height > lowest + bend) return height;
  return lowest + bend * Math.exp((height - lowest - bend) / bend);
}

/** Height of the untouched surface in metres above the floor of the sea. */
export const surface = (x: number, z: number): number => softened(shape(x, z));

function shape(x: number, z: number): number {
  const shore = inland(x, z);
  let height = SEA_LEVEL + shore * 0.085;
  if (shore > 0) {
    const level = LAND + 0.25 * noise(x, z, 70);
    height = mix(SEA_LEVEL, level, smoothstep(-4, 15, shore));
  }
  const gap = toPavement(x, z);
  const beside = smoothstep(1, 7, gap);
  const field = fieldAt(x, z);
  if (field) {
    const inside = -toRectangle(x, z, field.min, field.max);
    height += field.relief(x, z) * smoothstep(0, 5, inside) * beside;
  } else if (shore > 14) {
    height += 0.12 * noise(x, z, 9) * beside;
  }
  if (Math.abs(x - LAKE.x) < 45 && Math.abs(z - LAKE.z) < 30) {
    height = Math.min(height, Math.max(SEA_LEVEL - 0.1 + toLake(x, z) * 0.3, -2));
  }
  if (z < 5 && x > QUAY.min[0] - 12 && x < QUAY.max[0] + 12) {
    const quay = toRectangle(x, z, QUAY.min, QUAY.max);
    if (quay <= 0.01) return LAND;
    // Deep enough for the boat in front of it.
    if (z < QUAY.min[1]) {
      const aside = Math.max(QUAY.min[0] - x, x - QUAY.max[0], 0);
      return Math.min(height, aside * 0.4);
    }
    height = mix(LAND, height, smoothstep(0, 9, quay));
  }
  return height;
}

function fieldAt(x: number, z: number): Field | undefined {
  return FIELDS.find(({ min, max }) => x > min[0] && x < max[0] && z > min[1] && z < max[1]);
}

/** Share of the waves from the open sea that get to a place. */
export function exposure(x: number, z: number): number {
  if (z > 40 && Math.abs(x) < 130 && z < 128) return 0;
  return smoothstep(0.1, 1.4, SEA_LEVEL - surface(x, z));
}

/** What the ground is like, for the layer. */
export function terrainAt(x: number, z: number): TerrainPoint {
  const height = surface(x, z);
  const gap = toPavement(x, z);
  const field = fieldAt(x, z);
  const isShore = height < SEA_LEVEL + 0.62 + 0.12 * noise(x, z, 5);
  const material = field?.material ?? (isShore ? 'sand' : 'topsoil');
  const isGrass = !field && !isShore;
  return {
    height,
    bed: gap < 0 ? height : Math.max(height - DEPTH, 0),
    material,
    cover: isGrass ? 'grass' : material,
    toPavement: gap,
    exposure: exposure(x, z),
  };
}

/**
 * Where machines can be put down: the excavator, then the truck, and which way both of them face.
 * On its right, the truck is where the arm of the excavator can reach it.
 */
export const PLACES = {
  sand: [[-86, 26], [-85.1, 31.5], 0],
  dirt: [[-14, 28], [-13.1, 33.5], 0],
  gravel: [[77, 24], [77.9, 29.5], 0],
  clay: [[-107, 86], [-106.1, 91.5], 0],
  mud: [[-68, 90], [-67.1, 95.5], 0],
  snow: [[-10, 80], [-9.1, 85.5], 0],
  beach: [[-95, -14.5], [-88, -10], Math.PI / 2],
  lake: [[87, 73], [96, 70.5], -Math.PI / 2],
  quay: [[20, -38.2], [20.9, -32.7], 0],
} as const satisfies Record<string, readonly [Place, Place, number]>;

/** The big test zone, with all of the machines and ships. */
export const TEST_ZONE: Level = {
  world: WORLD,
  height: 7.5,
  seaLevel: SEA_LEVEL,
  depth: DEPTH,
  soils: ZONE_SOILS,
  surface,
  terrainAt,
  exposure,
  places: PLACES,
  lineUp: {
    excavator: PLACES.quay[0],
    truck: PLACES.quay[1],
    loader: [31, -34],
    bulldozer: [40, -34],
    roller: [49, -34],
    buggy: [12, -34],
  },
  beside: { bulldozer: [-9, 0], loader: [-9, 6], roller: [-8, -6], buggy: [6, -5] },
  berths: {
    barge: BERTH,
    ...(Object.fromEntries(
      Object.entries(SHIPS).map(([name, { berth }]) => [name, berth]),
    ) as Record<ShipName, Place>),
  },
  first: 'excavator',
  overview: { target: [0, 40], zoom: 0.24 },
};

/** World position on the surface. */
export const onSurface = ([x, z]: Place): Vec3 => [x, surface(x, z), z];
