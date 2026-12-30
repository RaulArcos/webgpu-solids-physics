import {
  BUCKET_PROFILE,
  combineRotations,
  rotateVector,
  rotationAround,
  type BucketCollider,
  type Mesh,
  type Model,
  type TrackCollider,
  type Vec3,
} from 'webgpu-solids-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import { clamp01 } from '../island/shapes';
import { springsFor } from './drivetrain';
import { degrees, leaning, Rover, type Pedals } from './rover';

const WHEEL = { radius: 0.72, width: 0.62, offset: 1.02, axle: 1.45 } as const;
const AXLES = [-WHEEL.axle, WHEEL.axle] as const;
/** Room inside: from the hinge to the teeth, depth and width. */
export const SCOOP: Vec3 = [1.35, 1.05, 2.5];
const PIVOT = [0.35, 1.95] as const;
const ARM_LENGTH = 2.95;
/** Radians that the arms are raised, and radians that the bucket looks down. */
const ARMS = { min: -0.28, max: 0.86, speed: 0.36, parked: -0.1 } as const;
/** At `level` its floor lies flat on the ground. */
const TILT = { min: 0.12, max: 2.15, speed: 0.85, level: 1.13, parked: 0.4 } as const;

/** N that the hydraulics move without effort. */
const STRONG = 60_000;
/** N down on the bucket at which a valve lets the arms up, or the front wheels would leave the ground. */
const MOST_DOWN = 22_000;

/** A loader on four big wheels, with a wide bucket in front that is carried level by itself. */
export class Loader extends Rover {
  readonly colliders;
  protected override readonly tools;
  readonly models: readonly Model[];
  readonly bucket: BucketCollider;
  protected readonly belts: readonly [readonly TrackCollider[], readonly TrackCollider[]];
  readonly #arms: Model;
  readonly #bucketModel: Model;
  readonly #link: Model;
  readonly #wheels: readonly {
    readonly model: Model;
    readonly side: 0 | 1;
    readonly axle: number;
  }[];
  #raised: number = ARMS.parked;
  #tilted: number = TILT.parked;

  constructor(position: Vec3) {
    super(position, {
      topSpeed: 6,
      reverseSpeed: 4,
      acceleration: 2.2,
      turnRate: 0.7,
      curvature: 0.28,
      axles: { at: AXLES, steers: [true, true], pivot: 0 },
      offset: WHEEL.offset,
      halfLength: WHEEL.axle,
      pull: [15_000, 60_000],
      motor: {
        drives: [0.5, 0.5],
        force: 85_000,
        brakes: 80_000,
        power: 130_000,
        topSpeed: 6,
        reverseSpeed: 4,
      },
    });
    const { body } = this;
    const wheels = (side: number): TrackCollider => ({
      ...this.belt(
        [0, WHEEL.radius, side * WHEEL.offset],
        [2 * (WHEEL.axle + WHEEL.radius), 2 * WHEEL.radius, WHEEL.width],
        720,
      ),
      axles: AXLES,
    });
    this.bucket = {
      shape: 'bucket',
      body,
      visible: false,
      position: [0, 0, 0],
      size: SCOOP,
      density: 260,
      digs: 0.55,
      friction: 0.35,
    };
    this.tools = [this.bucket];
    // Heavy at the back, or a full bucket would lift its rear wheels.
    const tractor = this.box([-1.5, 1.1, 0], [1.7, 0.9, 1.3], 3400);
    // It has no springs, only its large tyres.
    const hung = { ...this.bucket, position: [3.6, 1, 0] as Vec3 };
    const suspension = springsFor([wheels(-1), wheels(1), tractor, hung], AXLES, {
      sag: 0.045,
      droop: 0.045,
      bump: 0.09,
      damping: 0.35,
      wheelMass: 420,
    });
    const left = { ...wheels(-1), suspension };
    const right = { ...wheels(1), suspension };
    this.belts = [[left], [right]];
    this.connect(left, right);
    this.colliders = [left, right, tractor, this.bucket];
    this.#arms = { mesh: drawArms(), body };
    this.#link = { mesh: drawLink(), body };
    this.#bucketModel = { mesh: drawScoop(), body };
    const wheel = drawWheel();
    this.#wheels = ([0, 1] as const).flatMap((side) =>
      AXLES.map((_, axle) => ({ side, axle, model: { mesh: wheel, body } })),
    );
    this.models = [
      { mesh: drawTractor(), body },
      this.#arms,
      this.#link,
      this.#bucketModel,
      ...this.#wheels.map(({ model }) => model),
    ];
    this.#pose();
  }

  /** Weight in the bucket in kg. Only right while it hangs free. */
  get payload(): number {
    return Math.max(-(this.bucket.load?.force[1] ?? 0) / 9.81, 0);
  }

  protected work({ lift, tilt }: Pedals, step: number): void {
    const move = (value: number, by: number, { min, max, speed }: typeof ARMS | typeof TILT) =>
      Math.min(Math.max(value + by * speed * step, min), max);
    // The hydraulics give way when the bucket is stuck, or it would lift the machine instead.
    const strain = Math.hypot(...(this.bucket.load?.force ?? [0]));
    const ease = 1 - 0.7 * clamp01((strain - STRONG) / STRONG);
    const pressed = Math.max((this.bucket.load?.force[1] ?? 0) / MOST_DOWN - 1, 0);
    this.#raised = move(this.#raised, lift * ease + Math.min(pressed, 2), ARMS);
    this.#tilted = move(this.#tilted, tilt * ease, TILT);
    this.#pose();
  }

  protected get tool(): readonly number[] {
    return [this.#raised, this.#tilted, this.bend];
  }

  protected moveTool([raised = 0, tilted = 0, bend = 0]: readonly number[]): void {
    this.#raised = Math.min(Math.max(raised, ARMS.min), ARMS.max);
    this.#tilted = Math.min(Math.max(tilted, TILT.min), TILT.max);
    this.bend = bend;
    this.#pose();
  }

  protected park(): void {
    this.#raised = ARMS.parked;
    this.#tilted = TILT.parked;
    this.#pose();
  }

  #pose(): void {
    const hinge: Vec3 = [
      PIVOT[0] + ARM_LENGTH * Math.cos(this.#raised),
      PIVOT[1] + ARM_LENGTH * Math.sin(this.#raised),
      0,
    ];
    // The other way up than on an excavator, so that it opens to the front.
    const turn = combineRotations(leaning(-this.#tilted), rotationAround([1, 0, 0], 180));
    const [x, y] = rotateVector(turn, [SCOOP[0] / 2, SCOOP[1] / 2, 0]);
    this.bucket.position = [hinge[0] + x, hinge[1] + y, 0];
    this.bucket.rotation = turn;
    this.#bucketModel.position = hinge;
    this.#bucketModel.rotation = turn;
    this.#arms.position = [...PIVOT, 0];
    this.#arms.rotation = leaning(this.#raised);
    this.#link.position = [PIVOT[0] + 0.25, PIVOT[1] - 0.5, 0];
    this.#link.rotation = leaning(this.#raised * 0.85 + 0.12);
    for (const { model, side, axle } of this.#wheels) {
      const rolled = leaning(-this.turnOf(side, axle, WHEEL.radius));
      // All four wheels steer, those at the back the other way.
      const steered = rotationAround([0, 1, 0], degrees(this.angles[side][axle] ?? 0));
      model.position = [
        AXLES[axle]!,
        WHEEL.radius + this.riseOf(side, axle),
        (side === 0 ? -1 : 1) * WHEEL.offset,
      ];
      model.rotation = combineRotations(steered, rolled);
    }
  }
}

const YELLOW: Finish = ['#f0b323', 0.35];
const DARK: Finish = ['#33363a', 0.2];
const BLACK: Finish = ['#1c1d1f', 0.08];
const STEEL: Finish = ['#8b8f93', 0.5];
const WORN: Finish = ['#85807a', 0.5];
const GLASS: Finish = ['#22323c', 1];
const LAMP: Finish = ['#fff3c8', 0.9];

function drawTractor(): Mesh {
  const mesh = new MeshBuilder();
  mesh.box([0, 0.95, 0], [3.4, 0.5, 1.1], DARK);
  mesh.slab(
    [
      [-2.45, 1.05],
      [-0.75, 1.05],
      [-0.75, 1.95],
      [-2.3, 1.8],
    ],
    -0.72,
    0.72,
    YELLOW,
  );
  for (let i = 0; i < 4; i++) mesh.box([-2.42, 1.2 + i * 0.13, 0], [0.12, 0.05, 1], BLACK);
  mesh.box([-0.2, 1.4, 0], [1.2, 0.5, 1.4], YELLOW);
  mesh.box([-0.25, 2.2, 0], [1.15, 1.15, 1.3], GLASS);
  for (const x of [-0.8, 0.3]) {
    for (const z of [-0.64, 0.64]) mesh.box([x, 2.2, z], [0.09, 1.15, 0.09], YELLOW);
  }
  mesh.box([-0.25, 2.82, 0], [1.45, 0.12, 1.55], YELLOW);
  mesh.cylinder([-0.25, 2.86, 0.5], [-0.25, 3.02, 0.5], 0.08, ['#ff9d2e', 0.8], 12);
  mesh.cylinder([-1.5, 1.8, 0.4], [-1.5, 2.6, 0.4], 0.07, DARK, 12);
  for (const side of [-1, 1]) {
    mesh.box([0.55, 1.5, side * 0.4], [0.7, 1.05, 0.12], YELLOW);
    for (const x of [-WHEEL.axle, WHEEL.axle]) {
      mesh.box([x, 1.56, side * WHEEL.offset], [1.2, 0.07, WHEEL.width], YELLOW);
    }
    mesh.box([2, 1.72, side * 0.85], [0.1, 0.18, 0.24], LAMP);
    mesh.box([1.95, 1.6, side * 0.85], [0.08, 0.2, 0.1], DARK);
  }
  return mesh.build();
}

function drawArms(): Mesh {
  const mesh = new MeshBuilder();
  for (const side of [-1, 1]) {
    const z = side * 0.52;
    mesh.slab(
      [
        [-0.12, -0.16],
        [1.6, -0.02],
        [ARM_LENGTH + 0.1, -0.13],
        [ARM_LENGTH + 0.1, 0.13],
        [1.5, 0.36],
        [-0.12, 0.16],
      ],
      z - 0.07,
      z + 0.07,
      YELLOW,
    );
  }
  mesh.box([1.75, 0.12, 0], [0.24, 0.24, 1], YELLOW);
  mesh.cylinder([0, 0, -0.62], [0, 0, 0.62], 0.1, STEEL, 12);
  mesh.cylinder([ARM_LENGTH, 0, -0.66], [ARM_LENGTH, 0, 0.66], 0.09, STEEL, 12);
  return mesh.build();
}

/** The cylinders that raise the arms. */
function drawLink(): Mesh {
  const mesh = new MeshBuilder();
  for (const side of [-1, 1]) {
    mesh.cylinder([0, 0, side * 0.36], [0.9, 0.16, side * 0.36], 0.1, DARK, 12);
    mesh.cylinder([0.8, 0.14, side * 0.36], [1.5, 0.3, side * 0.36], 0.06, ['#d4d8dc', 0.95], 12);
  }
  return mesh.build();
}

/** In the axes of the collider, around the hinge. */
function drawScoop(): Mesh {
  const mesh = new MeshBuilder();
  const [length, depth, width] = SCOOP;
  const half = width / 2;
  const plate = 0.08;
  const outline = BUCKET_PROFILE.map(([x, y]) => [x * length, y * depth] as const);
  outline.slice(1).forEach((b, i) => {
    const a = outline[i]!;
    const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const out = [
      ((b[1] - a[1]) / size) * (plate / 2),
      ((a[0] - b[0]) / size) * (plate / 2),
    ] as const;
    const shift = (p: readonly [number, number]) => [p[0] + out[0], p[1] + out[1]] as const;
    mesh.plate(shift(a), shift(b), plate, -half - plate, half + plate, i === 0 ? WORN : YELLOW);
  });
  for (const side of [-1, 1]) {
    const z = side * (half + plate / 2);
    mesh.slab(outline, z - plate / 2, z + plate / 2, YELLOW);
  }
  for (let i = 0; i < 9; i++) {
    const z = (i / 8 - 0.5) * (width - 0.1);
    mesh.slab(
      [
        [length - 0.08, 0.11],
        [length - 0.03, -0.02],
        [length + 0.2, -0.09],
        [length + 0.08, 0.12],
      ],
      z - 0.05,
      z + 0.05,
      STEEL,
    );
  }
  return mesh.build();
}

function drawWheel(): Mesh {
  const mesh = new MeshBuilder();
  const { radius, width } = WHEEL;
  const half = width / 2;
  mesh.cylinder([0, 0, -half], [0, 0, half], radius - 0.05, BLACK, 28);
  for (let i = 0; i < 18; i++) {
    const angle = (i / 18) * 2 * Math.PI;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const side = i % 2 === 0 ? 1 : -1;
    const at = (r: number, t: number): readonly [number, number] => [c * r - s * t, s * r + c * t];
    mesh.slab(
      [at(radius - 0.08, -0.05), at(radius, -0.05), at(radius, 0.05), at(radius - 0.08, 0.05)],
      Math.min(0, side * half),
      Math.max(0, side * half),
      BLACK,
    );
  }
  for (const side of [-1, 1]) {
    mesh.cylinder([0, 0, side * (half - 0.1)], [0, 0, side * (half + 0.01)], 0.4, YELLOW, 20);
    mesh.cylinder([0, 0, side * half], [0, 0, side * (half + 0.05)], 0.14, DARK, 12);
    for (let i = 0; i < 8; i++) {
      const angle = (i / 8) * 2 * Math.PI;
      const [x, y] = [0.27 * Math.cos(angle), 0.27 * Math.sin(angle)];
      mesh.cylinder([x, y, side * half], [x, y, side * (half + 0.04)], 0.035, DARK, 6);
    }
  }
  return mesh.build();
}
