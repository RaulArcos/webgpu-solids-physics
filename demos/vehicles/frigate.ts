import type { Vec3 } from 'webgpu-solids-physics';
import type { Finish, MeshBuilder } from '../excavator/mesh-builder';

type Ring = readonly [y: number, front: number, back: number, halfWidth: number];

const HAZE_GREY: Finish = ['#8d959b', 0.25];
const PALE_GREY: Finish = ['#a3aaaf', 0.25];
const DARK: Finish = ['#4a5056', 0.25];
const PANEL: Finish = ['#c3c8ca', 0.3];
const WINDOW: Finish = ['#141c22', 1];
const MARKING: Finish = ['#e8e8e2', 0.2];
const RED: Finish = ['#a8322b', 0.2];
const DOME: Finish = ['#d5d8d8', 0.35];

/** Thickness of what is painted on the deck, in metres. */
const PAINT = 0.03;

/**
 * What stands on the deck of a frigate like the F110: a gun, launch cells, a tower with flat radars, a
 * mast, a funnel, a hangar and a flight deck. In shares of half the length and half the width, and in
 * metres above the deck, which is at the height `deck`.
 */
export function drawFrigateTop(mesh: MeshBuilder, [ex, , ez]: Vec3, deck: number): void {
  const x = (share: number) => share * ex;
  const z = (share: number) => share * ez;

  /** A block whose sides lean, given as outlines from bottom to top. */
  const tower = (rings: readonly Ring[], finish: Finish): void => {
    const corners = ([y, front, back, half]: Ring): Vec3[] => [
      [x(front), deck + y, z(half)],
      [x(front), deck + y, -z(half)],
      [x(back), deck + y, -z(half)],
      [x(back), deck + y, z(half)],
    ];
    for (let i = 0; i + 1 < rings.length; i++) {
      const [low, high] = [corners(rings[i]!), corners(rings[i + 1]!)];
      for (let side = 0; side < 4; side++) {
        const next = (side + 1) % 4;
        mesh.face([low[side]!, low[next]!, high[next]!, high[side]!], finish);
      }
    }
    mesh.face(corners(rings.at(-1)!), finish);
  };
  const box = ([bx, y, bz]: Vec3, size: Vec3, finish: Finish) =>
    mesh.box([x(bx), deck + y, z(bz)], size, finish);
  const pole = (at: number, side: number, from: number, to: number, radius: number, f: Finish) =>
    mesh.cylinder([x(at), deck + from, z(side)], [x(at), deck + to, z(side)], radius, f, 12);

  // The gun, in a red circle, and the launch cells behind it.
  ring(mesh, [x(0.62), deck + 0.3, 0], 1.25, RED);
  tower(
    [
      [0.2, 0.66, 0.575, 0.27],
      [0.75, 0.655, 0.58, 0.24],
      [1.15, 0.625, 0.59, 0.13],
    ],
    PALE_GREY,
  );
  mesh.cylinder([x(0.63), deck + 0.75, 0], [x(0.76), deck + 1.1, 0], 0.075, DARK, 10);
  box([0.46, 0.2, 0], [1.9, 0.4, 1.9], HAZE_GREY);
  for (const row of [-1.5, -0.5, 0.5, 1.5]) {
    for (const column of [-1, 0, 1]) {
      const at: Vec3 = [x(0.46) + row * 0.44, deck + 0.41, column * 0.56];
      mesh.box(at, [0.34, 0.05, 0.44], DARK);
    }
  }

  // The bridge, as wide as the hull, and the tower with a radar on each of its sides.
  tower(
    [
      [0, 0.37, -0.1, 0.8],
      [1.25, 0.34, -0.09, 0.77],
    ],
    HAZE_GREY,
  );
  tower(
    [
      [1.25, 0.32, -0.05, 0.74],
      [2.15, 0.285, -0.04, 0.64],
    ],
    HAZE_GREY,
  );
  tower(
    [
      [1.62, 0.306, 0.05, 0.705],
      [1.9, 0.297, 0.05, 0.675],
    ],
    WINDOW,
  );
  tower(
    [
      [2.15, 0.24, -0.02, 0.56],
      [3.9, 0.17, 0.03, 0.34],
      [4.35, 0.15, 0.045, 0.24],
    ],
    PALE_GREY,
  );
  radars(mesh, [x(0.24), x(0.17)], [x(-0.02), x(0.03)], [z(0.56), z(0.34)], deck + 2.15, 1.75);

  // The mast, with its yards and domes.
  tower(
    [
      [4.35, 0.125, 0.07, 0.13],
      [5.6, 0.108, 0.085, 0.06],
    ],
    HAZE_GREY,
  );
  pole(0.097, 0, 5.6, 7.1, 0.05, DARK);
  for (const [y, width] of [
    [4.95, 2.1],
    [5.5, 1.5],
    [6.3, 0.8],
  ] as const) {
    box([0.097, y, 0], [0.09, 0.07, width], DARK);
  }
  for (const side of [-1, 1]) {
    dome(mesh, [x(0.0), deck + 2.5, side * z(0.46)], 0.27, DOME);
    dome(mesh, [x(0.3), deck + 1.42, side * z(0.66)], 0.19, DOME);
    dome(mesh, [x(-0.27), deck + 1.95, side * z(0.42)], 0.24, DOME);
  }

  // The funnel amidships, and boats behind doors below it.
  tower(
    [
      [0, -0.1, -0.24, 0.6],
      [0.75, -0.1, -0.24, 0.57],
    ],
    HAZE_GREY,
  );
  tower(
    [
      [0.75, -0.13, -0.235, 0.42],
      [2.3, -0.145, -0.215, 0.28],
    ],
    PALE_GREY,
  );
  tower(
    [
      [2.3, -0.15, -0.21, 0.24],
      [2.5, -0.155, -0.207, 0.2],
    ],
    DARK,
  );

  // The hangar, with a second gun and a radar on its roof.
  tower(
    [
      [0, -0.24, -0.55, 0.9],
      [1.6, -0.26, -0.545, 0.8],
    ],
    HAZE_GREY,
  );
  mesh.box([x(-0.549), deck + 0.72, 0], [0.12, 1.3, z(1.05)], DARK);
  tower(
    [
      [1.6, -0.3, -0.38, 0.35],
      [2.5, -0.315, -0.365, 0.22],
    ],
    PALE_GREY,
  );
  mesh.box([x(-0.34), deck + 2.68, 0], [0.12, 0.36, 1.3], DARK);
  tower(
    [
      [1.6, -0.45, -0.52, 0.24],
      [2.1, -0.46, -0.51, 0.16],
    ],
    PALE_GREY,
  );
  mesh.cylinder([x(-0.5), deck + 1.95, 0], [x(-0.56), deck + 2.1, 0], 0.05, DARK, 8);

  flightDeck(mesh, [x(-0.96), x(-0.57)], z(0.6), deck + 0.22);
}

/** The flat radars on the four sides of a tower that leans in from `low` to `high`. */
function radars(
  mesh: MeshBuilder,
  front: readonly [low: number, high: number],
  back: readonly [low: number, high: number],
  half: readonly [low: number, high: number],
  from: number,
  height: number,
): void {
  const mix = ([low, high]: readonly [number, number], t: number) => low + (high - low) * t;
  const [bottom, top, out] = [0.3, 0.85, 0.02];
  const y = (t: number) => from + height * t;
  const wide = 0.62;
  const across = (ends: readonly [number, number], sign: number, t: number, side: number): Vec3 => [
    mix(ends, t) + sign * out,
    y(t),
    side * mix(half, t) * wide,
  ];
  const along = (side: number, t: number, end: number): Vec3 => {
    const [a, b] = [mix(front, t), mix(back, t)];
    return [(a + b) / 2 + (end * (a - b) * wide) / 2, y(t), side * (mix(half, t) + out)];
  };
  const facing = (at: (t: number, side: number) => Vec3, isFlipped: boolean) => {
    const corners = [at(bottom, 1), at(bottom, -1), at(top, -1), at(top, 1)];
    mesh.face(isFlipped ? corners.reverse() : corners, PANEL);
  };
  facing((t, side) => across(front, 1, t, side), false);
  facing((t, side) => across(back, -1, t, side), true);
  facing((t, side) => along(1, t, side), true);
  facing((t, side) => along(-1, t, side), false);
}

/** Lines around the flight deck, and a circle for the helicopter. */
function flightDeck(
  mesh: MeshBuilder,
  [stern, front]: readonly [number, number],
  half: number,
  y: number,
): void {
  const [middle, length] = [(stern + front) / 2, front - stern];
  const line = 0.09;
  mesh.box([middle, y - 0.11, 0], [length + 0.3, 0.2, 2 * half + 0.3], DARK);
  for (const side of [-1, 1]) {
    mesh.box([middle, y, side * half], [length, PAINT, line], MARKING);
    mesh.box([middle + (side * length) / 2, y, 0], [line, PAINT, 2 * half], MARKING);
  }
  mesh.box([middle, y, 0], [length, PAINT, line], MARKING);
  ring(mesh, [middle, y, 0], half * 0.75, MARKING);
}

/** A circle painted on a deck. */
function ring(mesh: MeshBuilder, [x, y, z]: Vec3, radius: number, finish: Finish): void {
  const sides = 28;
  const at = (i: number, r: number): Vec3 => {
    const angle = (i / sides) * 2 * Math.PI;
    return [x + r * Math.cos(angle), y + PAINT, z - r * Math.sin(angle)];
  };
  for (let i = 0; i < sides; i++) {
    const inner = radius - 0.09;
    mesh.face([at(i, inner), at(i, radius), at(i + 1, radius), at(i + 1, inner)], finish);
  }
}

function dome(mesh: MeshBuilder, [x, y, z]: Vec3, radius: number, finish: Finish): void {
  const [sides, rows] = [12, 7];
  const normal = (row: number, i: number): Vec3 => {
    const tilt = (row / rows - 0.5) * Math.PI;
    const angle = (i / sides) * 2 * Math.PI;
    return [Math.cos(tilt) * Math.cos(angle), Math.sin(tilt), -Math.cos(tilt) * Math.sin(angle)];
  };
  const at = (n: Vec3): Vec3 => [x + n[0] * radius, y + n[1] * radius, z + n[2] * radius];
  for (let row = 0; row < rows; row++) {
    for (let i = 0; i < sides; i++) {
      const around = [
        normal(row, i),
        normal(row, i + 1),
        normal(row + 1, i + 1),
        normal(row + 1, i),
      ];
      mesh.face(around.map(at), finish, around);
    }
  }
}
