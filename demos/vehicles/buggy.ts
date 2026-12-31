import {
  rotationAround,
  type Mesh,
  type Model,
  type Suspension,
  type TrackCollider,
  type Vec3,
} from 'webgpu-solids-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import { springsFor, type Motor } from './drivetrain';
import { degrees, Rover, type Chassis } from './rover';
import { drawTyre, lugsOf, Tyre, type TyreType } from './tyre';

/** What sets one buggy apart from another. Metres, from the middle of the car on the ground. */
export interface BuggyType {
  readonly chassis: Pick<
    Chassis,
    | 'topSpeed'
    | 'reverseSpeed'
    | 'acceleration'
    | 'turnRate'
    | 'curvature'
    | 'grip'
    | 'slip'
    | 'steeringSeconds'
    | 'wheelspin'
    | 'downforce'
  >;
  readonly motor: Omit<Motor, 'topSpeed' | 'reverseSpeed'>;
  readonly tyre: TyreType;
  /** See `TrackCollider`. */
  readonly grip: number;
  /** From the middle to the wheels: to the side, and ahead or behind. */
  readonly offset: number;
  readonly axle: number;
  /** kg/m³ of the wheels, and where the frame has its weight. */
  readonly wheelDensity: number;
  readonly frame: { readonly position: Vec3; readonly size: Vec3; readonly density: number };
  readonly springs: Omit<Suspension, 'load'>;
  /** To the side: where the arms end at a wheel. */
  readonly hub: number;
  /** Up and to the side: where the arms start, and the top of the springs. */
  readonly hinge: { readonly y: number; readonly z: number };
  readonly shock: { readonly y: number; readonly z: number };
  readonly springPaint: string;
  readonly draw: () => Mesh;
}

/** Its engine is stronger than what loose ground can hold. */
export const DUNE_BUGGY: BuggyType = {
  chassis: {
    topSpeed: 30,
    reverseSpeed: 8,
    acceleration: 12,
    turnRate: 4.5,
    curvature: 0.42,
    grip: 13.5,
    slip: 0.1,
    wheelspin: [4, 1.5],
    // A light rack that a flick of the wrist turns.
    steeringSeconds: 0.07,
  },
  motor: {
    // Most of it at the back, so that the throttle helps to turn.
    drives: [0.6, 0.4],
    force: 15_000,
    brakes: 18_000,
    // Only at the back, to bring the tail around.
    handbrake: [4_500, 0],
    power: 260_000,
  },
  tyre: {
    radius: 0.46,
    width: 0.38,
    rows: 13,
    lugHeight: 0.07,
    rimRadius: 0.23,
    rim: ['#b9bcc0', 0.6],
    bolts: 12,
  },
  grip: 1.6,
  offset: 0.92,
  axle: 1.3,
  wheelDensity: 240,
  // Low, so that it slides in a bend before it falls over, and a little to the front, or its tail would come
  // around when the driver lets go of the throttle.
  frame: { position: [0.12, 0.62, 0], size: [2.4, 0.4, 0.9], density: 620 },
  // Long and soft, for the dunes.
  springs: { sag: 0.15, droop: 0.15, bump: 0.2, damping: 0.35, wheelMass: 28 },
  hub: 0.74,
  hinge: { y: 0.52, z: 0.36 },
  shock: { y: 0.98, z: 0.42 },
  springPaint: '#e8b93a',
  draw: drawFrame,
};

/** A light car for loose ground, with every wheel on a long arm of its own. */
export class Buggy extends Rover {
  readonly colliders;
  readonly models: readonly Model[];
  protected readonly belts: readonly [readonly TrackCollider[], readonly TrackCollider[]];
  readonly #type: BuggyType;
  readonly #axles: readonly [number, number];
  readonly #wheels: readonly {
    readonly tyre: Tyre;
    readonly arm: Model;
    readonly shock: Model;
    readonly side: 0 | 1;
    readonly axle: number;
  }[];

  constructor(position: Vec3, type: BuggyType = DUNE_BUGGY) {
    const { chassis, motor, tyre, grip, offset, axle, wheelDensity, frame, springs } = type;
    const { topSpeed, reverseSpeed } = chassis;
    const axles = [-axle, axle] as const;
    super(position, {
      ...chassis,
      axles: { at: axles, steers: [false, true], pivot: -axle },
      offset,
      halfLength: axle,
      pull: [1e5, 2e5],
      motor: { ...motor, topSpeed, reverseSpeed },
    });
    this.#type = type;
    this.#axles = axles;
    const { body } = this;
    const { radius, width } = tyre;
    const wheels = (side: number): TrackCollider => ({
      ...this.belt(
        [0, radius, side * offset],
        [2 * (axle + radius), 2 * radius, width],
        wheelDensity,
      ),
      axles,
      lugs: lugsOf(tyre),
      grip,
    });
    const middle = this.box(frame.position, frame.size, frame.density);
    const suspension = springsFor([wheels(-1), wheels(1), middle], axles, springs);
    const left = { ...wheels(-1), suspension };
    const right = { ...wheels(1), suspension };
    this.belts = [[left], [right]];
    this.connect(left, right);
    this.colliders = [left, right, middle];
    const wheel = drawTyre(tyre);
    const arms = [drawArm(type, -1), drawArm(type, 1)] as const;
    const shock = drawShock(type);
    this.#wheels = ([0, 1] as const).flatMap((side) =>
      axles.map((_, index) => ({
        side,
        axle: index,
        tyre: new Tyre(wheel, tyre, body),
        arm: { mesh: arms[side], body },
        shock: { mesh: shock, body },
      })),
    );
    this.models = [
      { mesh: type.draw(), body },
      ...this.#wheels.flatMap(({ tyre, arm, shock }) => [tyre.model, arm, shock]),
    ];
    this.#pose();
  }

  protected work(): void {
    this.#pose();
  }

  protected get tool(): readonly number[] {
    return [this.bend];
  }

  protected moveTool([bend = 0]: readonly number[]): void {
    this.bend = bend;
    this.#pose();
  }

  protected park(): void {
    this.#pose();
  }

  #pose(): void {
    const { tyre: wheel, offset, hub, hinge, shock: top } = this.#type;
    this.#wheels.forEach(({ tyre, arm, shock, side, axle }) => {
      const height = wheel.radius + this.riseOf(side, axle);
      const out = side === 0 ? -1 : 1;
      const x = this.#axles[axle]!;
      tyre.pose(
        [x, height, out * offset],
        this.angles[side][axle] ?? 0,
        this.turnOf(side, axle, wheel.radius),
      );
      const lift = Math.atan2(height - hinge.y, hub - hinge.z);
      arm.position = [x, hinge.y, out * hinge.z];
      arm.rotation = rotationAround([1, 0, 0], degrees(-out * lift));
      // From the frame down to the hub.
      const lean = Math.atan2(hub - top.z, top.y - height);
      shock.position = [x, top.y, out * top.z];
      shock.rotation = rotationAround([1, 0, 0], degrees(-out * lean));
    });
  }
}

const PAINT: Finish = ['#d4572a', 0.45];
const TUBE: Finish = ['#2a2d30', 0.4];
const DARK: Finish = ['#33363a', 0.2];
const SEAT: Finish = ['#3a3f45', 0.1];
const STEEL: Finish = ['#9a9ea2', 0.6];
const LAMP: Finish = ['#fff3c8', 0.9];

/** A ring on three spokes that leans towards the driver. */
export function drawSteeringWheel(mesh: MeshBuilder, [x, y, z]: Vec3): void {
  const [radius, lean, sides] = [0.17, 0.45, 16];
  const at = (share: number): Vec3 => {
    const angle = share * 2 * Math.PI;
    const up = radius * Math.cos(angle);
    return [x + up * Math.sin(lean), y + up * Math.cos(lean), z + radius * Math.sin(angle)];
  };
  for (let i = 0; i < sides; i++) {
    mesh.cylinder(at(i / sides), at((i + 1) / sides), 0.016, DARK, 8);
  }
  for (const share of [0.25, 0.5, 0.75]) mesh.cylinder([x, y, z], at(share), 0.012, STEEL, 6);
  mesh.cylinder([x, y, z], [x + 0.25, y - 0.14, z], 0.02, TUBE, 8);
}

/** With the engine at the back, and a cage around two seats. */
function drawFrame(): Mesh {
  const mesh = new MeshBuilder();
  const tube = (from: Vec3, to: Vec3, radius = 0.032) => mesh.cylinder(from, to, radius, TUBE, 10);
  mesh.box([-0.05, 0.5, 0], [2.3, 0.08, 1.1], DARK);
  // The nose, and the engine at the back.
  mesh.slab(
    [
      [0.55, 0.5],
      [1.75, 0.58],
      [1.75, 0.72],
      [0.55, 0.98],
    ],
    -0.42,
    0.42,
    PAINT,
  );
  mesh.box([-1.35, 0.78, 0], [0.7, 0.42, 0.66], DARK);
  for (const side of [-1, 1]) {
    mesh.box([-0.15, 0.68, side * 0.56], [1.5, 0.3, 0.05], PAINT);
    mesh.box([-0.35, 0.66, side * 0.27], [0.46, 0.14, 0.42], SEAT);
    mesh.plate([-0.62, 0.7], [-0.78, 1.32], 0.1, side * 0.27 - 0.2, side * 0.27 + 0.2, SEAT);
    mesh.cylinder([-1.7, 0.72, side * 0.2], [-2, 0.92, side * 0.2], 0.05, STEEL, 12);
    mesh.cylinder([1.72, 0.84, side * 0.3], [1.82, 0.84, side * 0.3], 0.1, LAMP, 14);
    // The cage.
    const z = side * 0.56;
    tube([0.6, 0.85, z], [0.12, 1.62, side * 0.5]);
    tube([0.12, 1.62, side * 0.5], [-0.8, 1.66, side * 0.5]);
    tube([-0.8, 1.66, side * 0.5], [-0.85, 0.55, z]);
    tube([-0.8, 1.66, side * 0.5], [-1.7, 0.75, side * 0.36]);
  }
  for (const [x, y] of [
    [0.12, 1.62],
    [-0.8, 1.66],
    [-0.85, 0.62],
  ] as const) {
    tube([x, y, -0.5], [x, y, 0.5]);
  }
  drawSteeringWheel(mesh, [0.39, 1, -0.27]);
  // A flag on a rod, which shows it behind a dune.
  tube([-1.6, 0.9, 0.3], [-1.72, 2.6, 0.3], 0.012);
  mesh.box([-1.9, 2.48, 0.3], [0.36, 0.22, 0.012], ['#e8b93a', 0.2]);
  return mesh.build();
}

/** From the frame to a wheel on one side, around its hinge. */
function drawArm({ hub, hinge }: BuggyType, side: number): Mesh {
  const mesh = new MeshBuilder();
  const length = hub - hinge.z;
  for (const along of [-0.22, 0.22]) {
    mesh.cylinder([along, 0, 0], [0, 0, side * length], 0.026, TUBE, 10);
  }
  return mesh.build();
}

/** A spring around a damper, down from where it hangs. */
function drawShock({ shock, tyre, springPaint }: BuggyType): Mesh {
  const mesh = new MeshBuilder();
  const length = shock.y - tyre.radius;
  mesh.cylinder([0, 0, 0], [0, -length, 0], 0.022, STEEL, 10);
  mesh.cylinder([0, -0.03, 0], [0, -0.65 * length, 0], 0.05, [springPaint, 0.5], 12);
  return mesh.build();
}
