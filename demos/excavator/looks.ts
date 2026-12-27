import { rotationAround, type Body, type Mesh, type Model, type Vec3 } from 'webgpu-solids-physics';
import { tilted, type Excavator } from './excavator';
import {
  BOOM_BEND,
  BOOM_LENGTH,
  BOOM_PIVOT,
  BUCKET_EAR,
  BUCKET_OUTLINE,
  BUCKET_WIDTH,
  joinBars,
  LINK_LENGTH,
  pointOn,
  ROCKER_PIVOT,
  solveArm,
  STICK_LENGTH,
  toBody,
  TRACK,
  type Point,
} from './geometry';
import { MeshBuilder, type Finish } from './mesh-builder';

const YELLOW: Finish = ['#e8a317', 0.35];
const DARK: Finish = ['#33363a', 0.2];
const BLACK: Finish = ['#1c1d1f', 0.1];
const STEEL: Finish = ['#8b8f93', 0.5];
const CHROME: Finish = ['#d4d8dc', 0.95];
const WORN: Finish = ['#6d6a66', 0.45];
const GLASS: Finish = ['#22323c', 1];
const LAMP: Finish = ['#fff3c8', 0.9];

const SHOES = 34;
/** Room for the shoes around the wheels. */
const SHOE_THICKNESS = 0.07;
/** Of the drawn bucket. The physics needs a thicker one. */
const PLATE = 0.09;

/** Everything there is to see of an excavator. Call `update` every frame after moving it. */
export class ExcavatorLooks {
  readonly models: readonly Model[];
  readonly #excavator: Excavator;
  readonly #house: Model;
  readonly #boom: Model;
  readonly #stick: Model;
  readonly #bucket: Model;
  readonly #rams: readonly Ram[];
  readonly #bars: readonly { readonly model: Model; readonly z: number; readonly kind: BarKind }[];
  readonly #shoes: readonly (readonly Model[])[];

  constructor(excavator: Excavator) {
    this.#excavator = excavator;
    const { body } = excavator;
    const part = (mesh: Mesh): Model => ({ mesh, body });
    this.#house = part(drawHouse());
    this.#boom = part(drawBoom());
    this.#stick = part(drawStick());
    this.#bucket = part(drawBucket());
    this.#rams = [
      new Ram(body, 1.25, 0.085, -0.34),
      new Ram(body, 1.25, 0.085, 0.34),
      new Ram(body, 1.35, 0.09, 0),
      new Ram(body, 1.05, 0.075, 0),
    ];
    const bar = drawBar();
    this.#bars = (['rocker', 'link'] as const).flatMap((kind) =>
      [-0.2, 0.2].map((z) => ({ kind, z, model: part(bar) })),
    );
    const shoe = drawShoe();
    this.#shoes = [0, 1].map(() => Array.from({ length: SHOES }, () => part(shoe)));
    this.models = [
      part(drawUndercarriage()),
      this.#house,
      this.#boom,
      this.#stick,
      this.#bucket,
      ...this.#rams.flatMap((ram) => ram.models),
      ...this.#bars.map((one) => one.model),
      ...this.#shoes.flat(),
    ];
    this.update();
  }

  update(): void {
    const { joints, travelled } = this.#excavator;
    const pose = solveArm(joints);
    const turn = rotationAround([0, 1, 0], (joints.swing * 180) / Math.PI);
    const place = (model: Model, at: Point, angle: number, z = 0) => {
      model.position = toBody(at, z, joints.swing);
      model.rotation = tilted(turn, angle);
    };
    place(this.#house, [0, 0], 0);
    for (const name of ['boom', 'stick', 'bucket'] as const) {
      const model = { boom: this.#boom, stick: this.#stick, bucket: this.#bucket }[name];
      place(model, pose[name].at, pose[name].angle);
    }

    const rocker = pointOn(pose.stick, ROCKER_PIVOT);
    const ear = pointOn(pose.bucket, BUCKET_EAR);
    const knee = joinBars(ear, rocker, LINK_LENGTH);
    const ends: readonly (readonly [Point, Point])[] = [
      [[0.98, 0.12], pointOn(pose.boom, [1.75, 0.3])],
      [[0.98, 0.12], pointOn(pose.boom, [1.75, 0.3])],
      [pointOn(pose.boom, [1.7, 1.0]), pointOn(pose.stick, [-0.5, 0.2])],
      [pointOn(pose.stick, [0.12, 0.42]), knee],
    ];
    this.#rams.forEach((ram, i) => ram.place(ends[i]![0], ends[i]![1], place));
    for (const { model, z, kind } of this.#bars) {
      const from = kind === 'rocker' ? rocker : ear;
      place(model, from, Math.atan2(knee[1] - from[1], knee[0] - from[0]), z);
    }
    this.#shoes.forEach((shoes, side) => {
      const z = (side === 0 ? -1 : 1) * TRACK.offset;
      shoes.forEach((shoe, i) => placeShoe(shoe, i / SHOES, travelled[side]!, z));
    });
  }
}

type BarKind = 'rocker' | 'link';
type Place = (model: Model, at: Point, angle: number, z?: number) => void;

/** A hydraulic cylinder: a barrel, and a rod that slides out of it. */
class Ram {
  readonly models: readonly [barrel: Model, rod: Model];

  constructor(
    body: Body,
    length: number,
    radius: number,
    readonly z: number,
  ) {
    const barrel = new MeshBuilder()
      .cylinder([0, 0, 0], [length, 0, 0], radius, YELLOW)
      .cylinder([length - 0.09, 0, 0], [length, 0, 0], radius * 1.18, DARK)
      .cylinder([0, 0, -radius * 1.2], [0, 0, radius * 1.2], radius * 1.1, DARK);
    const rod = new MeshBuilder()
      .cylinder([-length, 0, 0], [0, 0, 0], radius * 0.55, CHROME)
      .cylinder([0, 0, -radius * 1.2], [0, 0, radius * 1.2], radius, DARK);
    this.models = [
      { mesh: barrel.build(), body },
      { mesh: rod.build(), body },
    ];
  }

  place(from: Point, to: Point, place: Place): void {
    const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
    place(this.models[0], from, angle, this.z);
    place(this.models[1], to, angle, this.z);
  }
}

/** Puts a shoe somewhere around the track. `share` is its place in the row. */
function placeShoe(shoe: Model, share: number, travelled: number, z: number): void {
  const radius = TRACK.height / 2 - SHOE_THICKNESS / 2;
  const flat = TRACK.length - TRACK.height;
  const around = 2 * flat + 2 * Math.PI * radius;
  let s = (share * around + travelled) % around;
  if (s < 0) s += around;
  const y = TRACK.height / 2;
  // Forwards along the top, down in front, back along the bottom and up behind.
  let angle = 0;
  let position: Vec3;
  if (s < flat) {
    position = [s - flat / 2, y + radius, z];
  } else if (s < flat + Math.PI * radius) {
    angle = -(s - flat) / radius;
    position = [flat / 2 - radius * Math.sin(angle), y + radius * Math.cos(angle), z];
  } else if (s < 2 * flat + Math.PI * radius) {
    angle = -Math.PI;
    position = [flat / 2 - (s - flat - Math.PI * radius), y - radius, z];
  } else {
    angle = -Math.PI - (s - 2 * flat - Math.PI * radius) / radius;
    position = [-flat / 2 - radius * Math.sin(angle), y + radius * Math.cos(angle), z];
  }
  shoe.position = position;
  shoe.rotation = rotationAround([0, 0, 1], (angle * 180) / Math.PI);
}

function drawShoe(): Mesh {
  const length = (2 * (TRACK.length - TRACK.height) + Math.PI * TRACK.height) / SHOES;
  return new MeshBuilder()
    .box([0, 0, 0], [length * 0.9, SHOE_THICKNESS, TRACK.width], BLACK)
    .box([length * 0.25, SHOE_THICKNESS * 0.8, 0], [0.03, 0.06, TRACK.width], DARK)
    .build();
}

function drawUndercarriage(): Mesh {
  const mesh = new MeshBuilder();
  const y = TRACK.height / 2;
  const end = (TRACK.length - TRACK.height) / 2;
  const radius = y - SHOE_THICKNESS;
  mesh.box([0, 0.66, 0], [2.1, 0.34, 1.6], DARK);
  mesh.cylinder([0, 0.8, 0], [0, 1.02, 0], 0.72, BLACK, 24);
  for (const side of [-1, 1]) {
    const z = side * TRACK.offset;
    const [inner, outer] = [z - TRACK.width * 0.3, z + TRACK.width * 0.3];
    mesh.box([0, y + 0.04, z], [2 * end, 0.34, TRACK.width * 0.5], DARK);
    for (const x of [-end, end]) {
      mesh.cylinder([x, y, inner], [x, y, outer], radius, DARK, 20);
      mesh.cylinder([x, y, inner - 0.03], [x, y, outer + 0.03], radius * 0.5, YELLOW, 14);
    }
    for (let i = 0; i < 6; i++) {
      const x = -end + ((i + 0.75) * 2 * end) / 6.5;
      mesh.cylinder([x, 0.21, inner], [x, 0.21, outer], 0.13, STEEL, 12);
    }
  }
  return mesh.build();
}

function drawHouse(): Mesh {
  const mesh = new MeshBuilder();
  mesh.box([-0.3, 0.1, 0], [2.7, 0.16, 2.3], DARK);
  // Engine cover, with slanted edges, and the counterweight behind it.
  const cover: Point[] = [
    [-1.45, 0.18],
    [0.1, 0.18],
    [0.1, 0.98],
    [-0.1, 1.12],
    [-1.45, 1.12],
  ];
  mesh.slab(cover, -0.32, 1.13, YELLOW);
  mesh.slab(
    [
      [-1.45, 0.18],
      [-0.75, 0.18],
      [-0.75, 1.12],
      [-1.45, 1.12],
    ],
    -1.13,
    -0.32,
    YELLOW,
  );
  mesh.slab(
    [
      [-2.02, 0.32],
      [-1.86, 0.1],
      [-1.45, 0.1],
      [-1.45, 1.08],
      [-1.9, 1.08],
      [-2.02, 0.9],
    ],
    -1.15,
    1.15,
    DARK,
  );
  for (let i = 0; i < 6; i++) {
    mesh.box([-1.1 + i * 0.12, 0.66, 1.135], [0.05, 0.5, 0.02], BLACK);
  }
  mesh.box([0.62, 0.4, 0.78], [1.0, 0.44, 0.66], YELLOW);
  mesh.cylinder([-0.95, 1.1, 0.75], [-0.95, 1.5, 0.75], 0.06, STEEL, 12);
  mesh.box([-0.4, 1.14, 0.3], [0.7, 0.05, 0.8], DARK);

  // Cab: a frame of posts around dark glass.
  const [left, right] = [-1.13, -0.36];
  const glass: Point[] = [
    [-0.66, 0.2],
    [1.02, 0.2],
    [1.02, 0.75],
    [0.72, 1.82],
    [-0.66, 1.82],
  ];
  mesh.slab(glass, left + 0.03, right - 0.03, GLASS);
  for (const [from, to] of [
    [left, left + 0.07],
    [right - 0.07, right],
  ] as const) {
    glass.forEach((a, i) => mesh.plate(a, glass[(i + 1) % glass.length]!, 0.09, from, to, YELLOW));
    mesh.plate([0.02, 0.2], [0.02, 1.82], 0.07, from, to, YELLOW);
  }
  mesh.box([0.18, 0.4, (left + right) / 2], [1.7, 0.42, right - left + 0.02], YELLOW);
  mesh.box([0.04, 1.87, (left + right) / 2], [1.5, 0.08, right - left + 0.06], YELLOW);
  for (const z of [left + 0.15, right - 0.15]) mesh.box([0.76, 1.95, z], [0.08, 0.1, 0.14], LAMP);

  // Ears that hold the boom and its rams.
  for (const z of [-0.3, 0.3]) {
    mesh.slab(
      [
        [0.2, 0.1],
        [1.16, 0.04],
        [1.1, 0.22],
        [BOOM_PIVOT[0] + 0.14, BOOM_PIVOT[1] + 0.13],
        [BOOM_PIVOT[0] - 0.14, BOOM_PIVOT[1] + 0.13],
      ],
      z - 0.035,
      z + 0.035,
      DARK,
    );
  }
  mesh.cylinder([...BOOM_PIVOT, -0.38], [...BOOM_PIVOT, 0.38], 0.09, STEEL);
  mesh.cylinder([0.98, 0.12, -0.42], [0.98, 0.12, 0.42], 0.06, STEEL);
  return mesh.build();
}

function drawBoom(): Mesh {
  const mesh = new MeshBuilder();
  const [bx, by] = BOOM_BEND;
  const half = 0.2;
  // Two tapered halves that meet at the bend.
  mesh.slab(
    [
      [-0.12, -0.1],
      [0.12, -0.14],
      [bx + 0.08, by - 0.36],
      [bx - 0.05, by + 0.28],
      [-0.1, 0.13],
    ],
    -half,
    half,
    YELLOW,
  );
  mesh.slab(
    [
      [bx + 0.08, by - 0.36],
      [BOOM_LENGTH - 0.05, -0.14],
      [BOOM_LENGTH + 0.13, 0],
      [BOOM_LENGTH, 0.14],
      [bx - 0.05, by + 0.28],
    ],
    -half,
    half,
    YELLOW,
  );
  for (const z of [-0.1, 0.1]) {
    mesh.slab(
      [
        [1.42, by + 0.05],
        [1.98, by + 0.05],
        [1.78, 1.1],
        [1.62, 1.1],
      ],
      z - 0.03,
      z + 0.03,
      DARK,
    );
  }
  mesh.cylinder([1.75, 0.3, -0.42], [1.75, 0.3, 0.42], 0.075, STEEL);
  mesh.cylinder([BOOM_LENGTH, 0, -0.27], [BOOM_LENGTH, 0, 0.27], 0.1, STEEL);
  mesh.box([2.3, 0.72, 0.23], [0.12, 0.1, 0.06], LAMP);
  return mesh.build();
}

function drawStick(): Mesh {
  const mesh = new MeshBuilder();
  mesh.slab(
    [
      [-0.62, 0.12],
      [0.05, -0.18],
      [STICK_LENGTH, -0.1],
      [STICK_LENGTH + 0.1, 0.02],
      [STICK_LENGTH - 0.05, 0.11],
      [0.3, 0.27],
      [-0.56, 0.28],
    ],
    -0.15,
    0.15,
    YELLOW,
  );
  for (const z of [-0.1, 0.1]) {
    mesh.slab(
      [
        [-0.1, 0.24],
        [0.42, 0.24],
        [0.2, 0.5],
        [0.04, 0.5],
      ],
      z - 0.025,
      z + 0.025,
      DARK,
    );
  }
  mesh.cylinder([-0.5, 0.2, -0.2], [-0.5, 0.2, 0.2], 0.075, STEEL);
  mesh.cylinder([...ROCKER_PIVOT, -0.25], [...ROCKER_PIVOT, 0.25], 0.06, STEEL);
  mesh.cylinder([STICK_LENGTH, 0, -0.32], [STICK_LENGTH, 0, 0.32], 0.075, STEEL);
  return mesh.build();
}

function drawBar(): Mesh {
  return new MeshBuilder()
    .box([LINK_LENGTH / 2, 0, 0], [LINK_LENGTH, 0.1, 0.05], DARK)
    .cylinder([0, 0, -0.04], [0, 0, 0.04], 0.08, STEEL)
    .cylinder([LINK_LENGTH, 0, -0.04], [LINK_LENGTH, 0, 0.04], 0.08, STEEL)
    .build();
}

function drawBucket(): Mesh {
  const mesh = new MeshBuilder();
  const half = BUCKET_WIDTH / 2;
  // The outline runs clockwise from teeth to hinge, so the shell is on its left.
  BUCKET_OUTLINE.slice(1).forEach((b, i) => {
    const a = BUCKET_OUTLINE[i]!;
    const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const out: Point = [(((b[1] - a[1]) / size) * PLATE) / 2, (((a[0] - b[0]) / size) * PLATE) / 2];
    const shift = (p: Point): Point => [p[0] + out[0], p[1] + out[1]];
    mesh.plate(shift(a), shift(b), PLATE, -half - PLATE, half + PLATE, i === 0 ? WORN : DARK);
  });
  for (const side of [-1, 1]) {
    const z = side * (half + PLATE / 2);
    mesh.slab(BUCKET_OUTLINE, z - PLATE / 2, z + PLATE / 2, DARK);
    mesh.plate([1.3, 0.01], [0.04, 0.12], 0.1, z - PLATE * 0.65, z + PLATE * 0.65, WORN);
  }
  for (let i = 0; i < 5; i++) {
    const z = (i / 4 - 0.5) * (BUCKET_WIDTH - 0.02);
    mesh.slab(
      [
        [1.24, 0.12],
        [1.27, -0.02],
        [1.52, -0.1],
        [1.38, 0.13],
      ],
      z - 0.06,
      z + 0.06,
      STEEL,
    );
  }
  for (const z of [-0.24, 0.24]) {
    mesh.slab(
      [
        [-0.09, -0.07],
        [0.1, -0.08],
        [0.45, 0.62],
        [0.2, 0.62],
        [BUCKET_EAR[0] - 0.08, BUCKET_EAR[1] + 0.06],
      ],
      z - 0.03,
      z + 0.03,
      DARK,
    );
  }
  mesh.cylinder([...BUCKET_EAR, -0.3], [...BUCKET_EAR, 0.3], 0.06, STEEL);
  return mesh.build();
}
