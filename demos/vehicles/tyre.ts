import {
  combineRotations,
  rotationAround,
  type Body,
  type Lugs,
  type Mesh,
  type Model,
  type Vec3,
} from 'webgpu-solids-physics';
import { MeshBuilder, type Finish } from '../excavator/mesh-builder';

/** An off-road tyre on its rim. Sizes are in metres. */
export interface TyreType {
  /** To the tips of the lugs. */
  readonly radius: number;
  readonly width: number;
  /** Rows of lugs around it. */
  readonly rows: number;
  readonly lugHeight: number;
  readonly rimRadius: number;
  readonly rim: Finish;
  readonly bolts: number;
}

const RUBBER: Finish = ['#1d1e20', 0.06];
const HUB: Finish = ['#33363a', 0.25];
/** Rows by which a lug is further back at the shoulder than in the middle. This way it cleans itself. */
const SWEEP = 0.55;
/** Of the gap between two rows, how much is rubber. */
const LUG_SHARE = 0.42;
/** Share of the width of the tyre that its tread takes up at the bottom of the lugs. */
const CROWN = 0.86;
/**
 * Rows by which a wheel is seen to turn from one frame to the next, at most. With half a row or more, it would
 * seem to stand still or to turn backwards, like the wheels of a coach in an old film.
 */
const MOST_ROWS = 0.4;

/** What the soil has to know of the tread. */
export const lugsOf = ({ radius, rows, lugHeight }: TyreType): Lugs => ({
  height: lugHeight,
  gap: (2 * Math.PI * radius) / rows,
});

/** A wheel to look at. */
export class Tyre {
  readonly model: Model;
  /** Radians from one row of lugs to the next. */
  readonly #gap: number;
  /** Radians that it has turned, and those that one sees. */
  #turn: number | null = null;
  #shown = 0;

  /** All wheels of a machine can share the `mesh`. */
  constructor(mesh: Mesh, { rows }: TyreType, body: Body) {
    this.#gap = (2 * Math.PI) / rows;
    this.model = { mesh, body };
  }

  /** Call every frame. `steer` and `turn` are radians, to the left and forwards. */
  pose(position: Vec3, steer: number, turn: number): void {
    const most = MOST_ROWS * this.#gap;
    this.#shown += Math.min(Math.max(turn - (this.#turn ?? turn), -most), most);
    this.#turn = turn;
    const degrees = 180 / Math.PI;
    this.model.position = position;
    this.model.rotation = combineRotations(
      rotationAround([0, 1, 0], steer * degrees),
      rotationAround([0, 0, 1], -this.#shown * degrees),
    );
  }
}

export function drawTyre(type: TyreType): Mesh {
  const mesh = new MeshBuilder();
  const { radius, width, rows, lugHeight, rimRadius, rim, bolts } = type;
  const half = width / 2;
  const crown = CROWN * half;
  const base = radius - lugHeight;
  mesh.cylinder([0, 0, -crown], [0, 0, crown], base, RUBBER, 30);
  // The side walls, which bulge out below the tread.
  mesh.cylinder([0, 0, -half], [0, 0, half], base - 0.12 * (base - rimRadius), RUBBER, 30);
  const gap = (2 * Math.PI) / rows;
  for (let row = 0; row < rows; row++) {
    // The two halves take turns, so that one of them always holds.
    drawLug(mesh, type, row * gap, 1);
    drawLug(mesh, type, (row + 0.5) * gap, -1);
  }
  for (const side of [-1, 1]) {
    const at = (z: number): Vec3 => [0, 0, side * z];
    // A ring that clamps the tyre, and the dish inside of it.
    mesh.cylinder(at(half - 0.08), at(half + 0.012), rimRadius, rim, 24);
    mesh.cylinder(at(half), at(half + 0.016), 0.78 * rimRadius, HUB, 20);
    mesh.cylinder(at(half), at(half + 0.05), 0.3 * rimRadius, rim, 14);
    for (let i = 0; i < bolts; i++) {
      const angle = (i / bolts) * 2 * Math.PI;
      const [x, y] = [0.89 * rimRadius * Math.cos(angle), 0.89 * rimRadius * Math.sin(angle)];
      mesh.cylinder([x, y, side * half], [x, y, side * (half + 0.028)], 0.045 * rimRadius, HUB, 6);
    }
    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * 2 * Math.PI;
      const [x, y] = [0.54 * rimRadius * Math.cos(angle), 0.54 * rimRadius * Math.sin(angle)];
      mesh.cylinder([x, y, side * half], [x, y, side * (half + 0.034)], 0.1 * rimRadius, rim, 8);
    }
  }
  return mesh.build();
}

/** A bar from the middle of the tread over its shoulder, narrower at the top. */
function drawLug(mesh: MeshBuilder, type: TyreType, angle: number, side: 1 | -1): void {
  const { radius, width, rows, lugHeight } = type;
  const gap = (2 * Math.PI) / rows;
  const thickness = (LUG_SHARE * gap) / 2;
  const at = (r: number, a: number, z: number): Vec3 => [
    r * Math.cos(a),
    r * Math.sin(a),
    side * z,
  ];
  const base = radius - 1.4 * lugHeight;
  const ends = [
    { angle, z: 0.02 * width, top: radius },
    { angle: angle + 0.7 * SWEEP * gap, z: 0.36 * width, top: radius },
    // Down over the shoulder.
    { angle: angle + SWEEP * gap, z: 0.52 * width, top: radius - 1.1 * lugHeight },
  ];
  const sections = ends.map(({ angle: a, z, top }) => ({
    low: [at(base, a - thickness, z), at(base, a + thickness, z)] as const,
    high: [at(top, a - 0.75 * thickness, z), at(top, a + 0.75 * thickness, z)] as const,
  }));
  const face = (corners: readonly Vec3[]) =>
    mesh.face(side > 0 ? corners : [...corners].reverse(), RUBBER);
  for (const [i, from] of sections.slice(0, -1).entries()) {
    const to = sections[i + 1]!;
    face([from.high[0], to.high[0], to.high[1], from.high[1]].reverse());
    face([from.low[0], to.low[0], to.high[0], from.high[0]].reverse());
    face([from.high[1], to.high[1], to.low[1], from.low[1]].reverse());
  }
  const [first, last] = [sections[0]!, sections.at(-1)!];
  face([first.low[1], first.low[0], first.high[0], first.high[1]]);
  face([last.low[0], last.low[1], last.high[1], last.high[0]]);
}
