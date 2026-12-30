import type { Mesh, Vec3 } from 'webgpu-solids-physics';

/** `#rrggbb`, and how shiny it is from 0 to 1. */
export type Finish = readonly [color: string, shine: number];
type Point = readonly [x: number, y: number];

const subtract = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const normalize = (v: Vec3): Vec3 => {
  const size = Math.hypot(...v) || 1;
  return [v[0] / size, v[1] / size, v[2] / size];
};

/** Puts simple shapes together into one mesh. Metres, with x forwards, y up and z to the right. */
export class MeshBuilder {
  readonly #positions: number[] = [];
  readonly #normals: number[] = [];
  readonly #colors: number[] = [];

  /** A flat polygon without dents. Its corners go counterclockwise, seen from the front. */
  face(corners: readonly Vec3[], finish: Finish, normals?: readonly Vec3[]): this {
    // All of the triangles together, because some may have collapsed into a line.
    const total: [number, number, number] = [0, 0, 0];
    for (let i = 1; i + 1 < corners.length; i++) {
      const [a, b, c] = [corners[0]!, corners[i]!, corners[i + 1]!];
      cross(subtract(b, a), subtract(c, a)).forEach((value, axis) => (total[axis]! += value));
    }
    const flat = normalize(total);
    for (let i = 1; i + 1 < corners.length; i++) {
      for (const j of [0, i, i + 1]) {
        this.#positions.push(...corners[j]!);
        this.#normals.push(...(normals?.[j] ?? flat));
        this.#colors.push(...toRgb(finish[0]), finish[1]);
      }
    }
    return this;
  }

  /** An outline in x and y without dents, counterclockwise, pulled out from z `from` to `to`. */
  slab(outline: readonly Point[], from: number, to: number, finish: Finish): this {
    const at = ([x, y]: Point, z: number): Vec3 => [x, y, z];
    this.face(
      outline.map((p) => at(p, to)),
      finish,
    );
    this.face(outline.map((p) => at(p, from)).reverse(), finish);
    outline.forEach((p, i) => {
      const next = outline[(i + 1) % outline.length]!;
      this.face([at(p, from), at(next, from), at(next, to), at(p, to)], finish);
    });
    return this;
  }

  box([x, y, z]: Vec3, [sx, sy, sz]: Vec3, finish: Finish): this {
    const [w, h] = [sx / 2, sy / 2];
    const outline: Point[] = [
      [x - w, y - h],
      [x + w, y - h],
      [x + w, y + h],
      [x - w, y + h],
    ];
    return this.slab(outline, z - sz / 2, z + sz / 2, finish);
  }

  /** A plate of the given thickness from one point to the next, seen from the side. */
  plate(a: Point, b: Point, thickness: number, from: number, to: number, finish: Finish): this {
    const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [nx, ny] = [
      ((a[1] - b[1]) / size) * (thickness / 2),
      ((b[0] - a[0]) / size) * (thickness / 2),
    ];
    const outline: Point[] = [
      [a[0] - nx, a[1] - ny],
      [b[0] - nx, b[1] - ny],
      [b[0] + nx, b[1] + ny],
      [a[0] + nx, a[1] + ny],
    ];
    return this.slab(outline, from, to, finish);
  }

  cylinder(from: Vec3, to: Vec3, radius: number, finish: Finish, sides = 16): this {
    const axis = normalize(subtract(to, from));
    const side = normalize(cross(Math.abs(axis[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], axis));
    const up = cross(axis, side);
    const out = (i: number): Vec3 => {
      const angle = (i / sides) * 2 * Math.PI;
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      return [side[0] * c + up[0] * s, side[1] * c + up[1] * s, side[2] * c + up[2] * s];
    };
    const rim = (center: Vec3, n: Vec3): Vec3 => [
      center[0] + n[0] * radius,
      center[1] + n[1] * radius,
      center[2] + n[2] * radius,
    ];
    const normals = Array.from({ length: sides }, (_, i) => out(i));
    normals.forEach((n, i) => {
      const next = normals[(i + 1) % sides]!;
      this.face([rim(from, n), rim(from, next), rim(to, next), rim(to, n)], finish, [
        n,
        next,
        next,
        n,
      ]);
    });
    this.face(
      normals.map((n) => rim(to, n)),
      finish,
    );
    this.face(normals.map((n) => rim(from, n)).reverse(), finish);
    return this;
  }

  /** Puts another mesh in, moved by so many metres. */
  add({ positions, normals, colors }: Mesh, by: Vec3): this {
    for (let i = 0; i < positions.length; i++) this.#positions.push(positions[i]! + by[i % 3]!);
    for (const value of normals) this.#normals.push(value);
    for (const value of colors) this.#colors.push(value);
    return this;
  }

  build(): Mesh {
    return {
      positions: new Float32Array(this.#positions),
      normals: new Float32Array(this.#normals),
      colors: new Float32Array(this.#colors),
    };
  }
}

const toRgb = (hex: string) =>
  [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
