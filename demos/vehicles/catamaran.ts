import type { Vec3 } from 'webgpu-solids-physics';
import type { Finish, MeshBuilder } from '../excavator/mesh-builder';

const DARK: Finish = ['#23272b', 0.4];
const WHITE: Finish = ['#efece4', 0.5];
const GLASS: Finish = ['#16222b', 1];
const STEEL: Finish = ['#8f9498', 0.6];

/**
 * What a racing catamaran has on its two hulls: a wing from one to the other, a closed cockpit and an engine on
 * each stern. The sizes are half of those of the boat, and the same as what the water feels.
 */
export function drawCatamaranTop(mesh: MeshBuilder, [ex, ey, ez]: Vec3, paint: Finish): void {
  const side = (points: readonly (readonly [number, number])[]) =>
    points.map(([x, y]) => [x * ex, y * ey] as const);
  // The wing is thin at the front, where the air gets below it.
  mesh.slab(
    side([
      [-0.85, -0.03],
      [0.1, -0.04],
      [0.25, 0.06],
      [0.1, 0.18],
      [-0.85, 0.2],
    ]),
    -0.76 * ez,
    0.76 * ez,
    WHITE,
  );
  for (const z of [-0.34, 0.34]) {
    mesh.box([-0.32 * ex, 0.205 * ey, z * ez], [1.0 * ex, 0.012 * ey, 0.09 * ez], paint);
  }
  const cockpit = side([
    [-0.66, 0.18],
    [0.1, 0.18],
    [-0.12, 0.5],
    [-0.34, 0.66],
    [-0.5, 0.64],
  ]);
  mesh.slab(cockpit, -0.24 * ez, 0.24 * ez, paint);
  const pane = side([
    [-0.42, 0.42],
    [-0.08, 0.42],
    [-0.16, 0.52],
    [-0.33, 0.61],
    [-0.42, 0.61],
  ]);
  mesh.slab(pane, -0.246 * ez, 0.246 * ez, GLASS);
  mesh.plate([0.07 * ex, 0.24 * ey], [-0.11 * ex, 0.49 * ey], 0.03, -0.2 * ez, 0.2 * ez, GLASS);
  // A spoiler across both hulls.
  for (const z of [-0.6, 0.6]) {
    mesh.box([-0.74 * ex, 0.44 * ey, z * ez], [0.16 * ex, 0.52 * ey, 0.04], DARK);
  }
  mesh.plate([-0.88 * ex, 0.74 * ey], [-0.66 * ex, 0.69 * ey], 0.05, -0.8 * ez, 0.8 * ez, paint);
  for (const z of [-0.76, 0.76]) {
    mesh.box([-0.95 * ex, 0.42 * ey, z * ez], [0.1 * ex, 0.5 * ey, 0.17 * ez], DARK);
    mesh.box([-0.95 * ex, 0.69 * ey, z * ez], [0.12 * ex, 0.06 * ey, 0.19 * ez], WHITE);
    mesh.box([-0.98 * ex, 0.05 * ey, z * ez], [0.05 * ex, 0.4 * ey, 0.08 * ez], STEEL);
  }
}
