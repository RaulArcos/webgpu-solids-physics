export type Place = readonly [x: number, z: number];

export const clamp01 = (t: number) => Math.min(Math.max(t, 0), 1);
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** From 0 at `from` to 1 at `to`, with soft ends. */
export function smoothstep(from: number, to: number, value: number): number {
  const t = clamp01((value - from) / (to - from));
  return t * t * (3 - 2 * t);
}

/** Metres from a point to a line through several others, and how far along it that is. */
export function toLine(x: number, z: number, line: readonly Place[]) {
  let nearest = Infinity;
  let along = 0;
  let before = 0;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, az] = line[i]!;
    const [bx, bz] = line[i + 1]!;
    const [dx, dz] = [bx - ax, bz - az];
    const length = Math.hypot(dx, dz) || 1e-6;
    const t = clamp01(((x - ax) * dx + (z - az) * dz) / length ** 2);
    const distance = Math.hypot(x - ax - dx * t, z - az - dz * t);
    if (distance < nearest) {
      nearest = distance;
      along = before + t * length;
    }
    before += length;
  }
  return { distance: nearest, along };
}

/** Metres that a point is outside of a rectangle, negative inside of it. */
export function toRectangle(x: number, z: number, [minX, minZ]: Place, [maxX, maxZ]: Place) {
  const dx = Math.max(minX - x, x - maxX);
  const dz = Math.max(minZ - z, z - maxZ);
  return Math.max(dx, dz) < 0 ? Math.max(dx, dz) : Math.hypot(Math.max(dx, 0), Math.max(dz, 0));
}

/** The same numbers from 0 to 1 every time. */
export function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Smooth hills from -1 to 1, about `size` metres apart. */
export function noise(x: number, z: number, size: number): number {
  const at = (i: number, j: number) => {
    const value = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
    return value - Math.floor(value);
  };
  const [px, pz] = [x / size, z / size];
  const [i, j] = [Math.floor(px), Math.floor(pz)];
  const [u, v] = [smoothstep(0, 1, px - i), smoothstep(0, 1, pz - j)];
  const near = mix(at(i, j), at(i + 1, j), u);
  return 2 * mix(near, mix(at(i, j + 1), at(i + 1, j + 1), u), v) - 1;
}

/** A soft curve through all of the points, with a point about every metre. They can have more than a place. */
export function curve<Point extends readonly [number, number, ...number[]]>(
  points: readonly Point[],
  isLoop: boolean,
): Point[] {
  const count = points.length;
  const at = (i: number) =>
    points[isLoop ? (i + count) % count : Math.min(Math.max(i, 0), count - 1)]!;
  const result: Point[] = [];
  for (let i = 0; i < (isLoop ? count : count - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const steps = Math.max(Math.round(Math.hypot(c[0] - b[0], c[1] - b[1])), 1);
    for (let j = 0; j < steps; j++) {
      const t = j / steps;
      const blend = (axis: number) => {
        const [p, q, r, s] = [a[axis]!, b[axis]!, c[axis]!, d[axis]!];
        return q + 0.5 * t * (r - p + t * (2 * p - 5 * q + 4 * r - s + t * (3 * (q - r) + s - p)));
      };
      result.push(b.map((_, axis) => blend(axis)) as unknown as Point);
    }
  }
  result.push(isLoop ? result[0]! : at(count - 1));
  return result;
}
