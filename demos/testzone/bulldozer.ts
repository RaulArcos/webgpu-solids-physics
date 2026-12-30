import {
  combineRotations,
  rotationAround,
  type BoxCollider,
  type Mesh,
  type Model,
  type TrackCollider,
  type Vec3,
} from 'webgpu-solids-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import { clamp01 } from '../island/shapes';
import { leaning, Rover, type Pedals } from './rover';

const TRACK = { length: 3.5, height: 0.95, width: 0.75, offset: 1.1 } as const;
/** Height, width of the middle and of each wing, and thickness: at least two grid cells. */
const BLADE = { height: 1.25, width: 2.4, wing: 0.85, thickness: 0.52 } as const;
/** Metres from the middle of the machine, and radians that the wings are turned in. */
const REACH = 2.75;
const WING_ANGLE = 0.45;
/** Radians that the cutting edge is ahead of the top. */
const RAKE = 0.3;
/** Metres from the bottom of the tracks up to the cutting edge, and per second. */
const LOWEST = -0.22;
const HIGHEST = 1;
const PARKED = 0.35;
const LIFT_SPEED = 0.5;
/** N on the blade from which it rises by itself, like the load control of real ones, and where it does so at full speed. */
const HEAVY = [45_000, 90_000] as const;
const SHOES = 30;

interface Plate {
  readonly collider: BoxCollider;
  readonly center: Vec3;
  readonly yaw: number;
}

/** A crawler with a wide blade that pushes the ground ahead of it. */
export class Bulldozer extends Rover {
  readonly colliders;
  protected override readonly tools;
  readonly models: readonly Model[];
  /** Metres from the ground to the blade. */
  lift = PARKED;
  protected readonly belts: readonly [readonly TrackCollider[], readonly TrackCollider[]];
  readonly #blade: readonly Plate[];
  readonly #bladeModel: Model;
  readonly #arms: Model;
  readonly #shoes: readonly (readonly Model[])[];

  constructor(position: Vec3) {
    super(position, {
      topSpeed: 2.8,
      reverseSpeed: 3.2,
      acceleration: 1.8,
      turnRate: 0.6,
      offset: TRACK.offset,
      halfLength: TRACK.length / 2 - 0.45,
      // Less than the tracks can hold, or it would dig itself in.
      pull: [30_000, 110_000],
    });
    const { body } = this;
    const track = (side: number) =>
      this.belt(
        [-0.15, TRACK.height / 2, side * TRACK.offset],
        [TRACK.length, TRACK.height, TRACK.width],
        1500,
      );
    this.belts = [[track(-1)], [track(1)]];
    const plate = (center: Vec3, width: number, yaw: number): Plate => ({
      center,
      yaw,
      collider: {
        ...this.box(center, [BLADE.thickness, BLADE.height, width], 420, 0.06),
        digs: 0.95,
      },
    });
    const aside = BLADE.width / 2 + (BLADE.wing / 2) * Math.cos(WING_ANGLE) - 0.1;
    const ahead = (BLADE.wing / 2) * Math.sin(WING_ANGLE);
    this.#blade = [
      plate([0, 0, 0], BLADE.width, 0),
      plate([ahead, 0, -aside], BLADE.wing, WING_ANGLE),
      plate([ahead, 0, aside], BLADE.wing, -WING_ANGLE),
    ];
    this.tools = this.#blade.map(({ collider }) => collider);
    this.colliders = [
      ...this.belts.flat(),
      // The engine sits in front, but not so far that it stands on its nose.
      this.box([-0.25, 1.15, 0], [2.8, 0.8, 1.2], 1700),
      ...this.tools,
    ];

    this.#bladeModel = { mesh: drawBlade(), body };
    this.#arms = { mesh: drawArms(), body };
    const shoe = new MeshBuilder()
      .box([0, 0, 0], [0.24, 0.05, TRACK.width], BLACK)
      .box([0.06, 0.05, 0], [0.04, 0.08, TRACK.width], BLACK)
      .build();
    this.#shoes = [0, 1].map(() => Array.from({ length: SHOES }, () => ({ mesh: shoe, body })));
    this.models = [
      { mesh: drawTractor(), body },
      this.#bladeModel,
      this.#arms,
      ...this.#shoes.flat(),
    ];
    this.#pose();
  }

  protected work({ lift }: Pedals, step: number): void {
    const [from, to] = HEAVY;
    const relief = this.lift < 0 ? clamp01((this.resistance() - from) / (to - from)) : 0;
    const rate = Math.max(lift, -1 + relief) + relief;
    this.lift = Math.min(Math.max(this.lift + rate * LIFT_SPEED * step, LOWEST), HIGHEST);
    this.#pose();
  }

  protected get tool(): readonly number[] {
    return [this.lift];
  }

  protected moveTool([lift = PARKED]: readonly number[]): void {
    this.lift = Math.min(Math.max(lift, LOWEST), HIGHEST);
    this.#pose();
  }

  protected park(): void {
    this.lift = PARKED;
    this.#pose();
  }

  #pose(): void {
    const middle: Vec3 = [REACH, this.lift + BLADE.height / 2, 0];
    for (const { collider, center, yaw } of this.#blade) {
      collider.position = [middle[0] + center[0], middle[1], center[2]];
      collider.rotation = combineRotations(
        rotationAround([0, 1, 0], (yaw * 180) / Math.PI),
        leaning(RAKE),
      );
    }
    this.#bladeModel.position = middle;
    // The arms are hinged at the sides of the tracks.
    const rise = this.lift + 0.35 - ARM_PIVOT[1];
    this.#arms.position = ARM_PIVOT;
    this.#arms.rotation = leaning(Math.asin(rise / ARM_LENGTH));
    this.#shoes.forEach((shoes, side) => {
      const z = (side === 0 ? -1 : 1) * TRACK.offset;
      shoes.forEach((shoe, i) => {
        const [x, y, angle] = onTrack(i / SHOES, this.travelled[side as 0 | 1]);
        shoe.position = [x - 0.15, y + TRACK.height / 2, z];
        shoe.rotation = leaning(angle);
      });
    });
  }
}

/** Place and angle of a shoe that has gone some way around a track. */
function onTrack(share: number, travelled: number): [x: number, y: number, angle: number] {
  const radius = TRACK.height / 2 - 0.03;
  const flat = TRACK.length - TRACK.height;
  const bend = Math.PI * radius;
  const round = 2 * (flat + bend);
  // The lower run stands still on the ground, so the shoes go backwards there.
  const way = (((share * round - travelled) % round) + round) % round;
  if (way < flat) return [flat / 2 - way, -radius, Math.PI];
  if (way < flat + bend) {
    const angle = (way - flat) / radius;
    return [-flat / 2 - radius * Math.sin(angle), -radius * Math.cos(angle), Math.PI - angle];
  }
  if (way < 2 * flat + bend) return [-flat / 2 + (way - flat - bend), radius, 0];
  const angle = (way - 2 * flat - bend) / radius;
  return [flat / 2 + radius * Math.sin(angle), radius * Math.cos(angle), -angle];
}

const YELLOW: Finish = ['#e2a01c', 0.35];
const DARK: Finish = ['#33363a', 0.2];
const BLACK: Finish = ['#1c1d1f', 0.1];
const STEEL: Finish = ['#8b8f93', 0.5];
const WORN: Finish = ['#85807a', 0.5];
const GLASS: Finish = ['#22323c', 1];
const LAMP: Finish = ['#fff3c8', 0.9];

const ARM_PIVOT: Vec3 = [-0.3, 0.5, 0];
const ARM_LENGTH = 2.85;

function drawTractor(): Mesh {
  const mesh = new MeshBuilder();
  const radius = TRACK.height / 2;
  const half = (TRACK.length - TRACK.height) / 2;
  for (const side of [-1, 1]) {
    const z = side * TRACK.offset;
    mesh.box([-0.15, radius, z], [2 * half + 0.2, 0.42, 0.42], DARK);
    for (const x of [-half, half]) {
      mesh.cylinder(
        [x - 0.15, radius, z - 0.2],
        [x - 0.15, radius, z + 0.2],
        radius - 0.08,
        YELLOW,
        22,
      );
      mesh.cylinder([x - 0.15, radius, z - 0.24], [x - 0.15, radius, z + 0.24], 0.14, STEEL, 12);
    }
    for (let i = 0; i < 5; i++) {
      const x = -0.15 + (i / 4 - 0.5) * 1.7;
      mesh.cylinder([x, 0.2, z - 0.24], [x, 0.2, z + 0.24], 0.13, STEEL, 12);
    }
    mesh.box([-0.35, 1.1, z], [2.4, 0.07, TRACK.width], YELLOW);
    mesh.box([1.27, 1.7, side * 0.38], [0.06, 0.16, 0.2], LAMP);
  }
  mesh.box([-0.2, 0.85, 0], [2.7, 0.6, 1.4], DARK);
  // The bonnet slopes towards the blade.
  mesh.slab(
    [
      [-0.2, 1.05],
      [1.25, 1.05],
      [1.25, 1.8],
      [-0.2, 1.95],
    ],
    -0.58,
    0.58,
    YELLOW,
  );
  for (let i = 0; i < 5; i++) mesh.box([1.27, 1.15 + i * 0.12, 0], [0.04, 0.05, 0.95], BLACK);
  mesh.cylinder([0.65, 1.8, 0.3], [0.65, 2.55, 0.3], 0.07, DARK, 12);
  // The cab, with a roof on four posts.
  mesh.box([-0.85, 1.45, 0], [1.3, 0.75, 1.5], YELLOW);
  mesh.box([-0.85, 2.2, 0], [1.2, 0.8, 1.4], GLASS);
  for (const x of [-1.43, -0.27]) {
    for (const z of [-0.69, 0.69]) mesh.box([x, 2.2, z], [0.1, 0.85, 0.1], YELLOW);
  }
  mesh.box([-0.85, 2.66, 0], [1.5, 0.12, 1.66], YELLOW);
  mesh.box([-1.65, 1.25, 0], [0.4, 0.7, 1.4], YELLOW);
  return mesh.build();
}

/** Around the middle of its back, with the hollow side ahead. */
function drawBlade(): Mesh {
  const mesh = new MeshBuilder();
  const h = BLADE.height / 2;
  const half = BLADE.thickness / 2;
  const profile = [
    [half, -h],
    [half * 0.35, -h * 0.5],
    [half * 0.2, 0],
    [half * 0.4, h * 0.55],
    [half, h],
  ] as const;
  const aside = BLADE.width / 2;
  const [wingX, wingZ] = [BLADE.wing * Math.sin(WING_ANGLE), BLADE.wing * Math.cos(WING_ANGLE)];
  for (let i = 0; i + 1 < profile.length; i++) {
    const [a, b] = [profile[i]!, profile[i + 1]!];
    const finish = i === 0 ? WORN : YELLOW;
    const thick = 0.12;
    // From left to right.
    const strip = (from: Vec3, to: Vec3) => {
      const at = (p: readonly [number, number], end: Vec3, back: number): Vec3 => [
        end[0] + p[0] - back,
        p[1],
        end[2],
      ];
      mesh.face([at(a, to, 0), at(a, from, 0), at(b, from, 0), at(b, to, 0)], finish);
      mesh.face([at(a, from, thick), at(a, to, thick), at(b, to, thick), at(b, from, thick)], DARK);
      if (i === 0)
        mesh.face([at(a, from, 0), at(a, to, 0), at(a, to, thick), at(a, from, thick)], WORN);
      if (i === profile.length - 2) {
        mesh.face([at(b, to, 0), at(b, from, 0), at(b, from, thick), at(b, to, thick)], YELLOW);
      }
      for (const [end, flip] of [
        [from, false],
        [to, true],
      ] as const) {
        const corners = [at(a, end, thick), at(b, end, thick), at(b, end, 0), at(a, end, 0)];
        mesh.face(flip ? corners.reverse() : corners, finish);
      }
    };
    strip([wingX, 0, -aside - wingZ], [0, 0, -aside]);
    strip([0, 0, -aside], [0, 0, aside]);
    strip([0, 0, aside], [wingX, 0, aside + wingZ]);
  }
  for (const z of [-0.8, 0, 0.8]) mesh.box([-0.14, 0, z], [0.2, 2 * h - 0.1, 0.12], DARK);
  return mesh.build();
}

/** From the hinge at the origin ahead to the blade. */
function drawArms(): Mesh {
  const mesh = new MeshBuilder();
  const outer = TRACK.offset + TRACK.width / 2 + 0.12;
  for (const side of [-1, 1]) {
    mesh.box([ARM_LENGTH / 2, 0, side * outer], [ARM_LENGTH, 0.24, 0.16], YELLOW);
    mesh.cylinder([0, 0, side * (outer - 0.2)], [0, 0, side * (outer + 0.12)], 0.17, STEEL, 14);
  }
  return mesh.build();
}
