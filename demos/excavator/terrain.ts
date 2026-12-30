import type { Fill, MaterialOptions, TankSize } from 'webgpu-solids-physics';

export const YARD: TankSize = { width: 26, height: 7, depth: 17 };
/** How deep one can dig before hitting rock, in metres. */
export const DIG_DEPTH = 1.6;
/** Where the machine starts, facing +x. */
export const START = [-3, 0] as const;
/** Middle of the skip, to the left of the machine. */
export const SKIP = [-3, -5.4] as const;

const LEVEL = 1.9;
const TOPSOIL = 0.45;

const smooth = (t: number) => {
  const s = Math.min(Math.max(t, 0), 1);
  return s * s * (3 - 2 * s);
};
/** 1 in the middle of a circle and 0 outside of it. */
const bump = (x: number, z: number, cx: number, cz: number, radius: number) =>
  smooth(1 - Math.hypot(x - cx, z - cz) / radius);

/** Height of the natural ground. */
export function groundLevel(x: number, z: number): number {
  const hills =
    0.55 * Math.sin(x * 0.42 + 0.8) * Math.cos(z * 0.5 - 0.4) +
    0.2 * Math.sin(x * 0.9 - z * 0.7) +
    0.06 * Math.sin(x * 2.3 + z * 1.7) +
    // Up to a ridge at the far end.
    1.5 * smooth((x - 6.5) / 5) * (0.75 + 0.25 * Math.cos(z * 0.6));
  // Level around the machine and the skip.
  const flat = Math.max(
    smooth(1.7 - Math.hypot(x - START[0], z - START[1]) / 4),
    smooth(1.7 - Math.hypot(x - SKIP[0], z - SKIP[1]) / 3),
  );
  const hollow = 0.7 * bump(x, z, -9.6, 3.6, 3.6);
  return LEVEL + hills * (1 - flat) - hollow;
}

/** How much of the topsoil is mud, 0 to 1. */
const isMuddy = (x: number, z: number) => bump(x, z, -9.6, 3.6, 3.3) > 0.12;

/** A round heap on top of the ground. */
function heap(material: string, cx: number, cz: number, radius: number, height: number): Fill {
  return {
    material,
    // The small gap keeps the ground below from counting as part of the heap, so all of it is loose.
    base: (x, z) => groundLevel(x, z) + 0.002,
    height: (x, z) => {
      const distance = Math.hypot(x - cx, z - cz) / radius;
      const round = height * (1 - distance) - 0.12 * height * Math.max(1 - distance * 4, 0);
      return groundLevel(x, z) + round;
    },
  };
}

/** Like the built-in materials, but as strong and as coarse as they are at full size. */
export const SOILS: Readonly<Record<string, MaterialOptions>> = {
  topsoil: { base: 'dirt', cohesion: 6000, dampCohesion: 6000, brittleness: 12, grainSize: 0.035 },
  subsoil: {
    base: 'clay',
    cohesion: 11_000,
    dampCohesion: 11_000,
    friction: 26,
    brittleness: 10,
    healing: 0.5,
    grainSize: 0.04,
  },
  sand: { base: 'sand', dampCohesion: 1500, grainSize: 0.022 },
  gravel: { base: 'gravel', grainSize: 0.075 },
  mud: { base: 'mud', cohesion: 9000, dampCohesion: 9000, viscosity: 0.05, grainSize: 0.03 },
};

export const LAYERS: readonly Fill[] = [
  { material: 'subsoil', height: (x, z) => groundLevel(x, z) - TOPSOIL },
  {
    material: 'topsoil',
    base: (x, z) => groundLevel(x, z) - TOPSOIL,
    height: (x, z) => groundLevel(x, z) - (isMuddy(x, z) ? TOPSOIL : 0),
  },
  {
    material: 'mud',
    base: (x, z) => groundLevel(x, z) - TOPSOIL,
    height: (x, z) => groundLevel(x, z) - (isMuddy(x, z) ? 0 : TOPSOIL),
  },
  heap('sand', 5.2, -4.6, 3, 1.7),
  heap('gravel', 5, 4.8, 2.7, 1.6),
];
