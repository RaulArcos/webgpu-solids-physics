import {
  combineRotations,
  rotationAround,
  type Mesh,
  type Model,
  type TrackCollider,
  type Vec3,
} from 'webgpu-solids-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import { springsFor } from './drivetrain';
import { degrees, leaning, Rover } from './rover';

const WHEEL = { radius: 0.46, width: 0.38, offset: 0.92, axle: 1.3 } as const;
const AXLES = [-WHEEL.axle, WHEEL.axle] as const;
const PADDLES = 16;
const PADDLE_GAP = (2 * Math.PI) / PADDLES;
/** Metres from the middle to where the arms end at a wheel, to where they start, and to the top of the springs. */
const HUB = 0.74;
const HINGE = { y: 0.52, z: 0.36 } as const;
const SHOCK = { y: 0.98, z: 0.42 } as const;

/** A light car for the dunes. Its engine is stronger than what loose ground can hold. */
export class Buggy extends Rover {
  readonly colliders;
  readonly models: readonly Model[];
  protected readonly belts: readonly [readonly TrackCollider[], readonly TrackCollider[]];
  readonly #wheels: readonly {
    /** One to see each paddle of, and one for when they are a blur. */
    readonly models: readonly [Model, Model];
    readonly arm: Model;
    readonly shock: Model;
    readonly side: 0 | 1;
    readonly axle: number;
  }[];

  readonly #turns: number[] = [];

  constructor(position: Vec3) {
    super(position, {
      topSpeed: 20,
      reverseSpeed: 5,
      acceleration: 7,
      turnRate: 2,
      curvature: 0.24,
      grip: 9,
      axles: { at: AXLES, steers: [false, true], pivot: -WHEEL.axle },
      offset: WHEEL.offset,
      halfLength: WHEEL.axle,
      pull: [1e5, 2e5],
      motor: {
        drives: [0.62, 0.38],
        force: 9500,
        brakes: 13_000,
        power: 95_000,
        topSpeed: 20,
        reverseSpeed: 5,
      },
    });
    const { body } = this;
    const wheels = (side: number): TrackCollider => ({
      ...this.belt(
        [0, WHEEL.radius, side * WHEEL.offset],
        [2 * (WHEEL.axle + WHEEL.radius), 2 * WHEEL.radius, WHEEL.width],
        240,
      ),
      axles: AXLES,
    });
    // Low, so that it slides in a bend before it falls over, and a little to the front, or its tail would come
    // around when the driver lets go of the throttle.
    const frame = this.box([0.12, 0.62, 0], [2.4, 0.4, 0.9], 620);
    // Long and soft, for the dunes.
    const suspension = springsFor([wheels(-1), wheels(1), frame], AXLES, {
      sag: 0.15,
      droop: 0.15,
      bump: 0.2,
      damping: 0.35,
      wheelMass: 28,
    });
    const left = { ...wheels(-1), suspension };
    const right = { ...wheels(1), suspension };
    this.belts = [[left], [right]];
    this.connect(left, right);
    this.colliders = [left, right, frame];
    const [wheel, blur] = [drawWheel(true), drawWheel(false)];
    const arms = [drawArm(-1), drawArm(1)] as const;
    const shock = drawShock();
    this.#wheels = ([0, 1] as const).flatMap((side) =>
      AXLES.map((_, axle) => ({
        side,
        axle,
        models: [
          { mesh: wheel, body },
          { mesh: blur, body, visible: false },
        ] as const,
        arm: { mesh: arms[side], body },
        shock: { mesh: shock, body },
      })),
    );
    this.models = [
      { mesh: drawFrame(), body },
      ...this.#wheels.flatMap(({ models, arm, shock }) => [...models, arm, shock]),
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
    this.#wheels.forEach(({ models, arm, shock, side, axle }, i) => {
      const turn = this.turnOf(side, axle, WHEEL.radius);
      // Paddles that move on by half of the gap between them in a frame would seem to turn backwards.
      const isBlurred = Math.abs(turn - (this.#turns[i] ?? turn)) > 0.35 * PADDLE_GAP;
      this.#turns[i] = turn;
      const rise = this.riseOf(side, axle);
      const out = side === 0 ? -1 : 1;
      const x = AXLES[axle]!;
      const steered = rotationAround([0, 1, 0], degrees(this.angles[side][axle] ?? 0));
      models.forEach((model, n) => {
        model.visible = isBlurred === (n === 1);
        model.position = [x, WHEEL.radius + rise, out * WHEEL.offset];
        model.rotation = combineRotations(steered, leaning(-turn));
      });
      const lift = Math.atan2(WHEEL.radius + rise - HINGE.y, HUB - HINGE.z);
      arm.position = [x, HINGE.y, out * HINGE.z];
      arm.rotation = rotationAround([1, 0, 0], degrees(-out * lift));
      // From the frame down to the hub.
      const lean = Math.atan2(HUB - SHOCK.z, SHOCK.y - WHEEL.radius - rise);
      shock.position = [x, SHOCK.y, out * SHOCK.z];
      shock.rotation = rotationAround([1, 0, 0], degrees(-out * lean));
    });
  }
}

const PAINT: Finish = ['#d4572a', 0.45];
const TUBE: Finish = ['#2a2d30', 0.4];
const DARK: Finish = ['#33363a', 0.2];
const SEAT: Finish = ['#3a3f45', 0.1];
const TYRE: Finish = ['#1b1c1e', 0.08];
const STEEL: Finish = ['#9a9ea2', 0.6];
const LAMP: Finish = ['#fff3c8', 0.9];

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
  mesh.cylinder([0.42, 0.98, -0.27], [0.36, 1.02, -0.27], 0.16, DARK, 16);
  // A flag on a rod, which shows it behind a dune.
  tube([-1.6, 0.9, 0.3], [-1.72, 2.6, 0.3], 0.012);
  mesh.box([-1.9, 2.48, 0.3], [0.36, 0.22, 0.012], ['#e8b93a', 0.2]);
  return mesh.build();
}

/** From the frame to a wheel on one side, around its hinge. */
function drawArm(side: number): Mesh {
  const mesh = new MeshBuilder();
  const length = HUB - HINGE.z;
  for (const along of [-0.22, 0.22]) {
    mesh.cylinder([along, 0, 0], [0, 0, side * length], 0.026, TUBE, 10);
  }
  return mesh.build();
}

/** A spring around a damper, down from where it hangs. */
function drawShock(): Mesh {
  const mesh = new MeshBuilder();
  mesh.cylinder([0, 0, 0], [0, -0.5, 0], 0.022, STEEL, 10);
  mesh.cylinder([0, -0.03, 0], [0, -0.34, 0], 0.05, ['#e8b93a', 0.5], 12);
  return mesh.build();
}

function drawWheel(hasPaddles: boolean): Mesh {
  const mesh = new MeshBuilder();
  const { radius, width } = WHEEL;
  const half = width / 2;
  mesh.cylinder([0, 0, -half], [0, 0, half], radius - (hasPaddles ? 0.04 : 0.02), TYRE, 24);
  // Paddles, to throw sand with.
  for (let i = 0; hasPaddles && i < PADDLES; i++) {
    const angle = i * PADDLE_GAP;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const at = (r: number, t: number): readonly [number, number] => [c * r - s * t, s * r + c * t];
    mesh.slab(
      [at(radius - 0.06, -0.025), at(radius, -0.02), at(radius, 0.02), at(radius - 0.06, 0.025)],
      -half + 0.02,
      half - 0.02,
      TYRE,
    );
  }
  for (const side of [-1, 1]) {
    mesh.cylinder([0, 0, side * (half - 0.06)], [0, 0, side * (half + 0.01)], 0.24, STEEL, 18);
    for (let i = 0; i < 5; i++) {
      const angle = (i / 5) * 2 * Math.PI;
      const [x, y] = [0.14 * Math.cos(angle), 0.14 * Math.sin(angle)];
      mesh.cylinder([x, y, side * half], [x, y, side * (half + 0.02)], 0.055, DARK, 8);
    }
  }
  return mesh.build();
}
