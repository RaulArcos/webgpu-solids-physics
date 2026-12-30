import type { Mesh, Vec3 } from 'webgpu-solids-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import type { BuggyType } from './buggy';

/** For desert races: wider and lower than the one for the dunes, with three times the power, tyres that stick and a floor that sucks it down. */
export const RACING_BUGGY: BuggyType = {
  chassis: {
    topSpeed: 46,
    reverseSpeed: 10,
    acceleration: 20,
    turnRate: 4.5,
    curvature: 0.4,
    grip: 20,
    slip: 0.08,
    wheelspin: [4, 1.5],
    downforce: 12,
    steeringSeconds: 0.07,
  },
  motor: {
    drives: [0.6, 0.4],
    force: 30_000,
    brakes: 32_000,
    handbrake: [6_500, 0],
    power: 750_000,
  },
  tyre: {
    radius: 0.5,
    width: 0.42,
    rows: 15,
    lugHeight: 0.06,
    rimRadius: 0.27,
    rim: ['#2b2e31', 0.6],
    bolts: 16,
  },
  grip: 1.7,
  offset: 1.06,
  axle: 1.5,
  wheelDensity: 200,
  frame: { position: [0.1, 0.58, 0], size: [2.8, 0.38, 1], density: 640 },
  // It lands from metres up, so there is a long way for the wheels to go.
  springs: { sag: 0.17, droop: 0.17, bump: 0.3, damping: 0.42, wheelMass: 34 },
  hub: 0.86,
  hinge: { y: 0.5, z: 0.36 },
  shock: { y: 1.08, z: 0.44 },
  springPaint: '#d8362a',
  draw: drawRacer,
};

const PAINT: Finish = ['#1f63ad', 0.6];
const STRIPE: Finish = ['#f2f0ea', 0.5];
const TUBE: Finish = ['#24272a', 0.4];
const DARK: Finish = ['#2f3236', 0.25];
const SEAT: Finish = ['#15171a', 0.1];
const STEEL: Finish = ['#9a9ea2', 0.6];
const LAMP: Finish = ['#fff3c8', 0.9];

function drawRacer(): Mesh {
  const mesh = new MeshBuilder();
  const tube = (from: Vec3, to: Vec3, radius = 0.032) => mesh.cylinder(from, to, radius, TUBE, 10);
  mesh.box([-0.05, 0.46, 0], [2.9, 0.08, 1.1], DARK);
  // A long nose that slopes down to a bumper.
  mesh.slab(
    [
      [0.5, 0.48],
      [2, 0.56],
      [2, 0.68],
      [0.5, 1.02],
    ],
    -0.4,
    0.4,
    PAINT,
  );
  mesh.plate([0.52, 1.03], [1.98, 0.7], 0.02, -0.09, 0.09, STRIPE);
  mesh.box([-1.35, 0.78, 0], [0.95, 0.46, 0.62], DARK);
  mesh.box([-1.3, 1.08, 0], [0.42, 0.16, 0.34], STEEL);
  for (const side of [-1, 1]) {
    const at = (x: number, y: number, z: number): Vec3 => [x, y, side * z];
    // The sides are lower at the front.
    mesh.slab(
      [
        [-1, 0.5],
        [0.6, 0.5],
        [0.6, 0.84],
        [-1, 0.98],
      ],
      side * 0.58 - 0.025,
      side * 0.58 + 0.025,
      PAINT,
    );
    mesh.box(at(-0.25, 0.72, 0.61), [0.42, 0.32, 0.02], STRIPE);
    mesh.box(at(-0.35, 0.6, 0.27), [0.5, 0.14, 0.42], SEAT);
    mesh.plate([-0.62, 0.64], [-0.8, 1.3], 0.1, side * 0.27 - 0.21, side * 0.27 + 0.21, SEAT);
    mesh.cylinder(at(-1.75, 0.84, 0.18), at(-2.15, 1.02, 0.18), 0.055, STEEL, 12);
    // Mudguards over the front wheels.
    mesh.plate([1.05, 1.06], [1.95, 1.0], 0.03, side * 1.06 - 0.19, side * 1.06 + 0.19, PAINT);
    tube(at(1.45, 1.02, 1.0), at(1.3, 0.8, 0.4), 0.022);
    tube([0.62, 0.9, side * 0.56], at(0.08, 1.5, 0.48));
    tube(at(0.08, 1.5, 0.48), at(-0.85, 1.56, 0.48));
    tube(at(-0.85, 1.56, 0.48), at(-0.95, 0.5, 0.56));
    tube(at(-0.85, 1.56, 0.48), at(-1.85, 0.72, 0.34));
    tube(at(1.98, 0.6, 0.34), at(2.2, 0.72, 0.3), 0.028);
    // What holds the wing.
    tube(at(-1.75, 0.8, 0.3), at(-1.95, 1.5, 0.3), 0.022);
  }
  for (const [x, y] of [
    [0.08, 1.5],
    [-0.85, 1.56],
    [-0.95, 0.6],
  ] as const) {
    tube([x, y, -0.48], [x, y, 0.48]);
  }
  tube([2.2, 0.72, -0.3], [2.2, 0.72, 0.3], 0.028);
  mesh.box([-0.4, 1.6, 0], [0.8, 0.025, 0.92], PAINT);
  for (const z of [-0.33, -0.11, 0.11, 0.33]) {
    mesh.cylinder([0.06, 1.62, z], [0.16, 1.62, z], 0.085, LAMP, 14);
  }
  mesh.plate([-2.2, 1.56], [-1.8, 1.48], 0.03, -0.75, 0.75, PAINT);
  for (const z of [-0.75, 0.75]) mesh.box([-2, 1.52, z], [0.5, 0.24, 0.02], STRIPE);
  mesh.cylinder([0.4, 1, -0.27], [0.34, 1.04, -0.27], 0.16, DARK, 16);
  return mesh.build();
}
