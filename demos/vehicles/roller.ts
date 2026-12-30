import { type Mesh, type Model, type TrackCollider, type Vec3 } from 'webgpu-solids-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';
import { leaning, Rover } from './rover';

const DRUM = { radius: 0.74, width: 2.1, axle: 1.5 } as const;

/** A tandem roller. Its two steel drums press flat what they run over. */
export class Roller extends Rover {
  readonly colliders;
  readonly models: readonly Model[];
  protected readonly belts: readonly [readonly TrackCollider[], readonly TrackCollider[]];
  readonly #drums: readonly { readonly model: Model; readonly side: 0 | 1 }[];

  constructor(position: Vec3) {
    super(position, {
      topSpeed: 3,
      reverseSpeed: 3,
      acceleration: 1.2,
      turnRate: 0.4,
      curvature: 0.2,
      offset: DRUM.width / 4,
      halfLength: DRUM.axle,
      pull: [1e5, 2e5],
    });
    const { body } = this;
    // Each drum in two halves, so that one side can go faster in a bend, as on real ones.
    const halves = (side: number) =>
      [-1, 1].map((end) =>
        this.belt(
          [end * DRUM.axle, DRUM.radius, (side * DRUM.width) / 4],
          [2 * DRUM.radius, 2 * DRUM.radius, DRUM.width / 2],
          1900,
        ),
      );
    this.belts = [halves(-1), halves(1)];
    this.colliders = [...this.belts.flat(), this.box([0, 1.35, 0], [2, 0.7, 1.4], 900)];
    const drum = drawDrum();
    this.#drums = ([0, 1] as const).flatMap((side) =>
      [-1, 1].map((end) => ({
        side,
        model: {
          mesh: drum,
          body,
          position: [end * DRUM.axle, DRUM.radius, ((side === 0 ? -1 : 1) * DRUM.width) / 4],
        },
      })),
    );
    this.models = [{ mesh: drawFrame(), body }, ...this.#drums.map(({ model }) => model)];
  }

  protected get tool(): readonly number[] {
    return [];
  }

  protected moveTool(): void {
    this.#pose();
  }

  protected work(): void {
    this.#pose();
  }

  protected park(): void {
    this.#pose();
  }

  #pose(): void {
    for (const { model, side } of this.#drums) {
      model.rotation = leaning(-this.travelled[side] / DRUM.radius);
    }
  }
}

const ORANGE: Finish = ['#e0702a', 0.35];
const DARK: Finish = ['#33363a', 0.2];
const STEEL: Finish = ['#9b9fa3', 0.7];
const GLASS: Finish = ['#22323c', 1];
const LAMP: Finish = ['#fff3c8', 0.9];

function drawFrame(): Mesh {
  const mesh = new MeshBuilder();
  for (const side of [-1, 1]) {
    // A fork around each drum.
    const z = side * (DRUM.width / 2 + 0.1);
    for (const end of [-1, 1]) {
      mesh.box([end * DRUM.axle, 1.2, z], [0.34, 1.1, 0.1], ORANGE);
      mesh.cylinder(
        [end * DRUM.axle, DRUM.radius, z - 0.08],
        [end * DRUM.axle, DRUM.radius, z + 0.08],
        0.17,
        DARK,
        14,
      );
      mesh.box([end * 2.16, 1.78, side * 0.75], [0.08, 0.16, 0.26], LAMP);
    }
    mesh.box([0, 1.7, z], [3.4, 0.12, 0.1], ORANGE);
  }
  for (const end of [-1, 1]) {
    mesh.box([end * DRUM.axle, 1.74, 0], [1.3, 0.24, DRUM.width + 0.3], ORANGE);
  }
  mesh.box([0, 1.05, 0], [1.4, 0.5, 1.2], DARK);
  mesh.box([0, 1.55, 0], [2, 0.6, 1.7], ORANGE);
  mesh.box([-0.05, 2.35, 0], [1.25, 1, 1.4], GLASS);
  for (const x of [-0.66, 0.56]) {
    for (const z of [-0.69, 0.69]) mesh.box([x, 2.35, z], [0.09, 1, 0.09], ORANGE);
  }
  mesh.box([-0.05, 2.9, 0], [1.6, 0.12, 1.7], ORANGE);
  mesh.cylinder([0.4, 2.95, 0], [0.4, 3.12, 0], 0.08, ['#ff9d2e', 0.8], 12);
  return mesh.build();
}

function drawDrum(): Mesh {
  const mesh = new MeshBuilder();
  const half = DRUM.width / 4 - 0.01;
  mesh.cylinder([0, 0, -half], [0, 0, half], DRUM.radius, STEEL, 36);
  for (const side of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const angle = (i / 5) * 2 * Math.PI;
      const [x, y] = [0.45 * Math.cos(angle), 0.45 * Math.sin(angle)];
      mesh.cylinder([x, y, side * (half - 0.02)], [x, y, side * (half + 0.015)], 0.12, DARK, 12);
    }
  }
  return mesh.build();
}
