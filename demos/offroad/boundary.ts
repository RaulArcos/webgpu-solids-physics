import type { Mesh, Model } from 'webgpu-solids-physics';
import type { Swell } from 'webgpu-water-physics';
import { MeshBuilder } from '../excavator/mesh-builder';
import type { Place } from '../shared/shapes';
import { drawBuoy, leaning, waveAt } from '../shared/floating';
import { shove, weightOf, type Bulky } from '../vehicles/apart';
import type { Level } from './level';

/** Metres from the edge of the world to the line. A fast boat needs most of that to stop. */
const INSET = 22;
const CORNER = 34;
/** Metres from one mark to the next. */
const SPACING = 9;
/** Metres above the sea from which there are posts instead of buoys. */
const DRY = 0.15;
/** 1/s² for each metre beyond the line, and the most of it, in m/s². It gives way like a net. */
const STIFFNESS = 5;
const STRONGEST = 45;
/** Share of the push that is left once something goes back, so that it is not thrown out again. */
const RETURN = 0.03;

interface Mark {
  readonly model: Model;
  readonly place: Place;
  readonly floats: boolean;
}

/** What it has to know of the place. */
type Shore = Pick<Level, 'world' | 'seaLevel' | 'surface' | 'exposure'>;

/** A line of buoys at sea and of posts on land that shows where a level ends, and that holds machines back. */
export class Boundary {
  readonly models: readonly Model[];
  readonly #level: Shore;
  readonly #marks: readonly Mark[];
  readonly #half: Place;
  /** Metres that each machine was beyond the line in the last frame. */
  readonly #beyond = new WeakMap<Bulky, number>();

  constructor(level: Shore) {
    this.#level = level;
    this.#half = halfOf(level.world);
    const [buoy, post] = [drawBuoy(), drawPost()];
    this.#marks = around(this.#half).map((place): Mark => {
      const ground = level.surface(...place);
      const floats = ground < level.seaLevel + DRY;
      const height = floats ? level.seaLevel : ground;
      return {
        place,
        floats,
        model: { mesh: floats ? buoy : post, position: [place[0], height, place[1]] },
      };
    });
    this.models = this.#marks.map(({ model }) => model);
  }

  /** Call every frame, after everything has set its own `force` and `torque`. */
  hold(all: readonly Bulky[]): void {
    for (const one of all) {
      const { pose, mass } = one;
      const [x, , z] = pose.position;
      const { distance, outward } = outside(x, z, this.#half);
      const isReturning = distance < (this.#beyond.get(one) ?? 0);
      this.#beyond.set(one, distance);
      if (distance <= 0) continue;
      const push = -Math.min(distance * STIFFNESS, STRONGEST) * mass * (isReturning ? RETURN : 1);
      const [aside, , along] = weightOf(one);
      shove(one, [outward[0] * push, outward[1] * push], [x + aside, z + along]);
    }
  }

  /** Lets the buoys go up and down with the waves. */
  float(time: number, swells: readonly Swell[]): void {
    const { seaLevel, exposure } = this.#level;
    for (const { model, place, floats } of this.#marks) {
      if (!floats) continue;
      const [x, z] = place;
      const wave = waveAt(swells, x, z, time, seaLevel, exposure(x, z));
      model.position = [x, seaLevel + wave.height, z];
      model.rotation = leaning(0, wave.slope);
    }
  }
}

const halfOf = ({ width, depth }: Level['world']): Place => [width / 2 - INSET, depth / 2 - INSET];

/** Whether a place is at least so many metres inside of the line. */
export const isInside = (world: Level['world'], [x, z]: Place, margin: number): boolean =>
  outside(x, z, halfOf(world)).distance < -margin;

/** Metres outside of a rectangle with round corners, negative inside, and the way out of it. */
function outside(
  x: number,
  z: number,
  [halfX, halfZ]: Place,
): { readonly distance: number; readonly outward: Place } {
  const [px, pz] = [Math.abs(x) - halfX + CORNER, Math.abs(z) - halfZ + CORNER];
  const [sx, sz] = [Math.sign(x) || 1, Math.sign(z) || 1];
  if (px > 0 && pz > 0) {
    const size = Math.hypot(px, pz);
    return { distance: size - CORNER, outward: [(sx * px) / size, (sz * pz) / size] };
  }
  return px > pz
    ? { distance: px - CORNER, outward: [sx, 0] }
    : { distance: pz - CORNER, outward: [0, sz] };
}

/** Places on that line, one after the other. */
function around([halfX, halfZ]: Place): readonly Place[] {
  const [straightX, straightZ] = [2 * (halfX - CORNER), 2 * (halfZ - CORNER)];
  const arc = (Math.PI / 2) * CORNER;
  const length = 2 * (straightX + straightZ) + 4 * arc;
  const count = Math.round(length / SPACING);
  return Array.from({ length: count }, (_, i): Place => {
    let along = (i / count) * length;
    // Each side with the corner behind it, turned a quarter further every time.
    for (let side = 0; ; side++) {
      const [out, reach, straight] =
        side % 2 === 0 ? [halfZ, halfX - CORNER, straightX] : [halfX, halfZ - CORNER, straightZ];
      const onSide = along < straight;
      if (!onSide && along >= straight + arc && side < 3) {
        along -= straight + arc;
        continue;
      }
      const angle = onSide ? 0 : (along - straight) / CORNER;
      const ahead = onSide ? along - reach : reach + CORNER * Math.sin(angle);
      const aside = onSide ? out : out - CORNER + CORNER * Math.cos(angle);
      return turned([ahead, aside], side);
    }
  });
}

/** A quarter turn at a time. */
function turned([x, z]: Place, quarters: number): Place {
  if (quarters === 0) return [x, z];
  return turned([z, -x], quarters - 1);
}

function drawPost(): Mesh {
  const mesh = new MeshBuilder();
  const [red, white] = [['#c5362a', 0.3] as const, ['#f3efe6', 0.3] as const];
  for (let band = 0; band < 4; band++) {
    const from = band === 0 ? -0.6 : band * 0.4;
    mesh.cylinder([0, from, 0], [0, (band + 1) * 0.4, 0], 0.09, band % 2 ? white : red, 10);
  }
  return mesh.build();
}
