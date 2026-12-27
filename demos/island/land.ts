import type { Mesh, Model, Vec3 } from 'webgpu-solids-physics';
import {
  bedrock,
  besideRoad,
  coastline,
  MAP,
  PIT,
  PLUG,
  QUARRY,
  QUAY,
  ROADS,
  SEA_LEVEL,
  siteAt,
  surface,
  type Road,
} from './island';
import { mix, noise, smoothstep, toLine, toRectangle } from './shapes';

type Color = readonly [red: number, green: number, blue: number];

const GRASS: Color = [0.4, 0.5, 0.22];
const DRY_GRASS: Color = [0.56, 0.55, 0.3];
const SAND: Color = [0.85, 0.72, 0.495];
const ROCK: Color = [0.52, 0.49, 0.45];
const QUARRY_ROCK: Color = [0.62, 0.57, 0.5];
const YARD: Color = [0.6, 0.585, 0.55];
/** That of the floor of the sea, so that nobody sees where the land ends. */
const SEABED: Color = [0.435, 0.56, 0.525];
const SOIL_COLORS: Readonly<Record<string, Color>> = {
  topsoil: [0.42, 0.31, 0.22],
  gravel: [0.55, 0.53, 0.5],
  sand: SAND,
};
const ASPHALT: Color = [0.27, 0.28, 0.29];
const PAINT: Color = [0.93, 0.92, 0.86];

/** Metres along each side of a piece of the map, which is drawn or left out as a whole. */
const TILE = 12;
/** Metres between the corners of the land, usually and where somebody can dig. */
const COARSE = 1;
const FINE = 0.4;
/** The land is this far below the soil on top of it, and below roads. */
const HIDDEN = 0.1;
/** Height of what is not drawn at all. */
const NOTHING = -0.2;
/** Down along the edges of each piece, so that there are no gaps between coarse and fine ones. */
const SKIRT = 0.6;

const blend = (a: Color, b: Color, t: number): Color => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];

/** Red, green, blue and how wet it is. */
function colorAt(x: number, z: number, height: number, steep: number): number[] {
  // Hollows that the sea does not get to are dry, however deep they are.
  const isDry = coastline(x, z) > SEA_LEVEL + 0.5;
  const patches = 0.5 + 0.5 * noise(x, z, 17);
  const spots = noise(x, z, 4.3);
  let color = blend(GRASS, DRY_GRASS, 0.75 * patches + 0.12 * spots);
  const beach = smoothstep(SEA_LEVEL + 0.85, SEA_LEVEL + 0.5, height + 0.12 * spots);
  color = blend(color, SAND, beach);
  color = blend(color, ROCK, smoothstep(0.55, 0.85, steep + 0.08 * spots));
  const yard = toRectangle(x, z, [QUAY.from - 1, QUAY.z - 1], [QUAY.to + 5, -27.5]);
  color = blend(color, YARD, smoothstep(1.5, -0.5, yard + spots));
  const quarry = toRectangle(x, z, QUARRY.min, QUARRY.max);
  color = blend(color, QUARRY_ROCK, smoothstep(15, 9, quarry + 2 * spots));
  const site = siteAt(x, z);
  if (site) color = SOIL_COLORS[site.material]!;
  // Below the sea it looks darker anyway.
  if (toRectangle(x, z, PIT.min, PIT.max) < 0.3) color = SOIL_COLORS.topsoil!;
  if (isDry) return [...color, 0];
  const wet =
    0.7 *
    smoothstep(SEA_LEVEL + 0.22, SEA_LEVEL + 0.02, height) *
    smoothstep(SEA_LEVEL - 0.5, SEA_LEVEL - 0.05, height);
  // The ditch is dug into sand, up to where it meets the sea.
  const inDitch = Math.abs(z - PLUG.z) < 6 ? smoothstep(130, 118, x) * smoothstep(100, 104, x) : 0;
  const isBed = smoothstep(SEA_LEVEL - 0.3, 0.25, height) * (1 - inDitch);
  color = blend(color, SEABED, isBed);
  return [...color, wet];
}

/** Collects triangles around a middle. */
class Triangles {
  readonly #positions: number[] = [];
  readonly #normals: number[] = [];
  readonly #colors: number[] = [];

  constructor(
    readonly middle: Vec3,
    readonly grain: number,
  ) {}

  get isEmpty(): boolean {
    return this.#positions.length === 0;
  }

  corner(position: Vec3, normal: Vec3, color: readonly number[]): void {
    const { middle } = this;
    this.#positions.push(position[0] - middle[0], position[1] - middle[1], position[2] - middle[2]);
    this.#normals.push(...normal);
    this.#colors.push(...color);
  }

  build(): Model {
    const mesh: Mesh = {
      positions: new Float32Array(this.#positions),
      normals: new Float32Array(this.#normals),
      colors: new Float32Array(this.#colors),
      grain: this.grain,
    };
    return { mesh, position: this.middle, still: true };
  }
}

/** Distances to the nearest road at every metre, since working them out is slow. */
const roadside = surveyRoadside();

function surveyRoadside(): (x: number, z: number) => number {
  const columns = MAP.width + 1;
  const distances = new Float32Array(columns * (MAP.depth + 1)).fill(1e3);
  for (const { points, width } of ROADS) {
    for (const [x, z] of points) {
      const [column, row] = [x + MAP.width / 2, z + MAP.depth / 2];
      for (let r = Math.ceil(row - 8); r <= row + 8; r++) {
        for (let c = Math.ceil(column - 8); c <= column + 8; c++) {
          if (r < 0 || c < 0 || r > MAP.depth || c >= columns) continue;
          const index = r * columns + c;
          const distance = Math.hypot(r - row, c - column) - width / 2;
          distances[index] = Math.min(distances[index]!, distance);
        }
      }
    }
  }
  return (x, z) =>
    distances[Math.round(z + MAP.depth / 2) * columns + Math.round(x + MAP.width / 2)] ?? 1e3;
}

/** What is drawn of the land. The loose soil lies on top of it. */
function drawnHeight(x: number, z: number): number {
  const site = siteAt(x, z);
  if (site) return bedrock(x, z) - HIDDEN;
  // Where there is nothing but the floor of the sea, that should be seen.
  if (surface(x, z) < 0.04) return NOTHING;
  return surface(x, z) - (roadside(x, z) < -0.4 ? HIDDEN : 0);
}

function createTile(minX: number, minZ: number): Model | null {
  const middle: Vec3 = [minX + TILE / 2, 2, minZ + TILE / 2];
  const corners = [0, 0.5, 1].flatMap((u) =>
    [0, 0.5, 1].map((v) => [minX + u * TILE, minZ + v * TILE] as const),
  );
  const isFine = corners.some(([x, z]) => siteAt(x, z)) || isAlongQuay(minX, minZ);
  const count = Math.round(TILE / (isFine ? FINE : COARSE));
  const step = TILE / count;
  const triangles = new Triangles(middle, 0.05);
  const across = count + 3;
  const positions: Vec3[] = [];
  const normals: Vec3[] = [];
  const colors: number[][] = [];
  let highest = 0;
  for (let j = -1; j <= count + 1; j++) {
    for (let i = -1; i <= count + 1; i++) {
      const isSkirt = i < 0 || j < 0 || i > count || j > count;
      const x = minX + Math.min(Math.max(i, 0), count) * step;
      const z = minZ + Math.min(Math.max(j, 0), count) * step;
      const height = drawnHeight(x, z);
      highest = Math.max(highest, height);
      const reach = 0.5;
      const slopeX = (surface(x + reach, z) - surface(x - reach, z)) / (2 * reach);
      const slopeZ = (surface(x, z + reach) - surface(x, z - reach)) / (2 * reach);
      const size = Math.hypot(slopeX, 1, slopeZ);
      positions.push([x, height - (isSkirt ? SKIRT : 0), z]);
      normals.push([-slopeX / size, 1 / size, -slopeZ / size]);
      colors.push(colorAt(x, z, height, Math.hypot(slopeX, slopeZ)));
    }
  }
  // Out there, the floor of the sea is enough.
  if (highest < 0.03) return null;
  for (let j = 0; j < across - 1; j++) {
    for (let i = 0; i < across - 1; i++) {
      const a = j * across + i;
      const isNothing = [a, a + 1, a + across, a + across + 1].every(
        (index) => positions[index]![1] <= NOTHING,
      );
      if (isNothing) continue;
      for (const index of [a, a + across, a + 1, a + 1, a + across, a + across + 1]) {
        triangles.corner(positions[index]!, normals[index]!, colors[index]!);
      }
    }
  }
  return triangles.build();
}

const isAlongQuay = (minX: number, minZ: number) =>
  minZ <= QUAY.z && minZ + TILE >= QUAY.z && minX < QUAY.to + 8 && minX + TILE > QUAY.from - 8;

export function createLand(): Model[] {
  const tiles: Model[] = [];
  for (let x = -MAP.width / 2; x < MAP.width / 2; x += TILE) {
    for (let z = -MAP.depth / 2; z < MAP.depth / 2; z += TILE) {
      const tile = createTile(x, z);
      if (tile) tiles.push(tile);
    }
  }
  return tiles;
}

/** Metres of road in one piece. */
const PIECE = 40;
const ROAD_RISE = 0.03;
const PAINT_RISE = 0.012;
/** How far below the road its sides reach. */
const CURB = 0.35;

/** Asphalt with paint on it. */
export function createRoads(): Model[] {
  return ROADS.flatMap((road, order) => {
    const pieces: Model[] = [];
    for (let start = 0; start < road.points.length - 1; start += PIECE) {
      pieces.push(createRoadPiece(road, order, start));
    }
    return pieces;
  });
}

function createRoadPiece(road: Road, order: number, start: number): Model {
  const { points, width, isLoop } = road;
  const last = points.length - 1;
  const end = Math.min(start + PIECE, last);
  const center = points[Math.floor((start + end) / 2)]!;
  const triangles = new Triangles([center[0], 2, center[1]], 0.012);
  const rise = ROAD_RISE + order * 0.004;

  const at = (i: number, aside: number, lift: number): Vec3 => {
    const index = isLoop ? (i + last) % last : i;
    const [ax, az] = points[isLoop ? (index - 1 + last) % last : Math.max(index - 1, 0)]!;
    const [bx, bz] = points[isLoop ? (index + 1) % last : Math.min(index + 1, last)]!;
    const size = Math.hypot(bx - ax, bz - az) || 1;
    const [px, pz] = points[index]!;
    const x = px - ((bz - az) / size) * aside;
    const z = pz + ((bx - ax) / size) * aside;
    return [x, surface(x, z) + rise + lift, z];
  };
  const strip = (i: number, from: number, to: number, lift: number, color: Color) => {
    const quad = [at(i, from, lift), at(i, to, lift), at(i + 1, from, lift), at(i + 1, to, lift)];
    const paint = [...color, 0];
    for (const corner of [0, 1, 2, 2, 1, 3]) triangles.corner(quad[corner]!, [0, 1, 0], paint);
  };
  const curb = (i: number, side: number) => {
    const edge = (side * width) / 2;
    const [a, b] = [at(i, edge, 0), at(i + 1, edge, 0)];
    const down = ([x, y, z]: Vec3): Vec3 => [x, y - CURB, z];
    const size = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
    const normal: Vec3 = [(-side * (b[2] - a[2])) / size, 0, (side * (b[0] - a[0])) / size];
    const quad = side > 0 ? [a, down(a), b, down(b)] : [b, down(b), a, down(a)];
    for (const corner of [0, 1, 2, 2, 1, 3]) {
      triangles.corner(quad[corner]!, normal, [...ASPHALT, 0]);
    }
  };

  for (let i = start; i < end; i++) {
    strip(i, -width / 2, width / 2, 0, ASPHALT);
    curb(i, 1);
    curb(i, -1);
    const [x, z] = points[i]!;
    const others = ROADS.some(
      (other) => other !== road && toLine(x, z, other.points).distance < other.width / 2 + 1.5,
    );
    if (others) continue;
    const edge = width / 2 - 0.3;
    for (const side of [-1, 1]) {
      const [from, to] = side < 0 ? [-edge, -edge + 0.13] : [edge - 0.13, edge];
      strip(i, from, to, PAINT_RISE, PAINT);
    }
    if (i % 6 < 3) strip(i, -0.07, 0.07, PAINT_RISE, PAINT);
  }
  return triangles.build();
}

export { besideRoad };
