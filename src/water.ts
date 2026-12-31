/**
 * Puts sand, dirt and other loose material into the tank of webgpu-water-physics.
 *
 * Nothing here imports that package. The types below describe what it hands to its extensions, so
 * both libraries stay independent.
 */
import { compileTogether } from './gpu/pipeline';
import { SolidsError } from './errors';
import { NO_ROTATION } from './math/quaternion';
import type { Vec3 } from './math/vec3';
import {
  resolvePerformance,
  type PerformanceOptions,
  type PerformancePreset,
  type ResolvedPerformance,
} from './performance';
import { Pile, type PileOptions, type SolidsEmitter } from './pile';
import { resolveAppearance, type AppearanceOptions } from './rendering/appearance';
import type { Model } from './rendering/model';
import type { CameraFrame } from './rendering/orbit-camera';
import { SolidsRenderer } from './rendering/solids-renderer';
import type { Body, Load } from './simulation/body';
import type { Collider } from './simulation/collider';
import { completeConfig, stepSeconds, type SharedGrid } from './simulation/config';
import { EmitterFlow } from './simulation/emitter';
import type {
  BorrowedCollider,
  GranularSimulation,
  SharedSolver,
  Stir,
} from './simulation/granular-simulation';
import { BLOCK_SIZE, FIRST_BORROWED } from './simulation/layouts';
import { grainCapacity, type HeldBox, type SeabedPicture } from './simulation/living-land';
import type { Pose } from './simulation/pose';
import { isFilled } from './simulation/seeding';
import { toLand, type Hold, type TerrainOptions } from './simulation/terrain';

export type { Hold, TerrainOptions, TerrainPoint } from './simulation/terrain';

/** The part of `WaterHost` that is used here. */
export interface SolidsHost extends SharedGrid, SharedSolver {
  readonly device: GPUDevice;
  /** m/s² */
  readonly gravity: Vec3;
  /** The grid is a window that moves through an endless sea. */
  readonly isEndless?: boolean;
  /** Where the water looks up what is land. */
  readonly seabed?: SeabedPicture | null;
}

export interface SolidsLayerFrame {
  /** Seconds since the last frame. */
  readonly elapsed: number;
  readonly substeps: number;
  readonly gravity: Vec3;
  readonly stir: Stir | null;
  /** The collider of the water in each slot of its buffer. */
  readonly slots: readonly (BorrowedCollider | null)[];
  /** In an endless sea: the lowest cell of the grid along x and z, counted from `tankOrigin`. */
  readonly gridStart?: readonly [x: number, z: number];
  /** In an endless sea: the cell that the colliders count from. */
  readonly driftCells?: readonly [x: number, z: number];
}

/**
 * Options that the water decides are missing here: tank, detail, gravity and camera. The material uses
 * the grid of the water, so its number of particles follows from that.
 *
 * It also feels the colliders of the water, except for those with `waterOnly`, and `hollow` ones can
 * be filled.
 */
export interface SolidsLayerOptions extends PileOptions {
  appearance?: Pick<AppearanceOptions, 'grain'>;
  /**
   * The same as in `createSolids`, except for what belongs to the water: `stepMargin` only sets how
   * stiff the material is, and `autoResolution` and `timings` do nothing. Without `firmness`, the
   * material takes the same steps as the water. With it, `firmness` and `stepHeight` decide how many
   * steps it takes in each step of the water.
   */
  performance?: PerformancePreset | PerformanceOptions;
  /**
   * Solids that only the material feels, such as those of a digger. They are not drawn, so give them
   * a model. At most 40.
   */
  colliders?: Collider[];
  /** Triangle meshes to draw. */
  models?: Model[];
  /**
   * Size in metres of the land around the middle of an `endless` sea. Fills and `ground` can be anywhere
   * on it, but only what is in the `detailArea` of the water moves. The rest stays as it was left.
   */
  world?: { readonly width: number; readonly depth: number };
  /**
   * With a `world`: ground that can be dug everywhere. It is a surface that turns into grains around the
   * `focus` of the layer, and back again. Digging changes it for good, and the sea flows into what is
   * dug next to it. Replaces `ground`, `fill` and `emitters`.
   */
  terrain?: TerrainOptions;
  /** With a `terrain`: rooms whose load belongs to a machine. At most 4. */
  holds?: Hold[];
  /** How fast water sinks into the material, in m/s. Coarse sand is about 0.003 and gravel 0.03. */
  seepage?: number;
  /** Speed of the water that starts to carry resting grains away, in m/s. */
  erosionSpeed?: number;
}

/** Every grain at one moment. */
export interface Grains {
  /** x, y and z of one after the other, in metres. */
  readonly positions: Float32Array;
  /** For each of them, an index into `names`. */
  readonly materials: Uint8Array;
  readonly names: readonly string[];
}

/** Creates material for the `extensions` option of `createWater`. */
export function createSolidsLayer(options: SolidsLayerOptions = {}): SolidsLayer {
  return new SolidsLayer(options);
}

interface Running {
  readonly pile: Pile;
  readonly simulation: GranularSimulation;
  readonly renderer: SolidsRenderer;
  /** Seconds simulated so far, the same as in the water. */
  time: number;
}

/** Loose material in a tank of water. Can be used by one simulation at a time. */
export class SolidsLayer {
  /** Nozzles that pour material. Add, remove or change them at any time. */
  readonly emitters: SolidsEmitter[];
  /** Solids that only the material feels. Add, remove or move them at any time. */
  readonly colliders: Collider[];
  /** Triangle meshes to draw. Their `body` can also be a floating collider of the water. */
  readonly models: Model[];
  /** With a `terrain`: rooms whose load belongs to a machine. */
  readonly holds: Hold[];
  /** With a `terrain`: where the ground is loose. The middle of the `detailArea` if null. */
  focus: readonly [x: number, z: number] | null = null;
  readonly #options: SolidsLayerOptions;
  readonly #emitterFlow = new EmitterFlow();
  #appearance: AppearanceOptions;
  #running: Running | null = null;

  /** @internal */
  constructor(options: SolidsLayerOptions) {
    this.#options = options;
    this.#appearance = options.appearance ?? {};
    this.emitters = options.emitters ?? [];
    this.colliders = options.colliders ?? [];
    this.models = options.models ?? [];
    this.holds = options.holds ?? [];
  }

  /** 0 until the water has started. */
  get particleCount(): number {
    const simulation = this.#running?.simulation;
    return simulation?.land?.grainCount ?? simulation?.particleCount ?? 0;
  }

  /**
   * How hard the material pushes on a collider of the water, averaged over half a second. The weight
   * of what a boat carries is `-force[1]`.
   */
  loadOn(collider: BorrowedCollider): Load | undefined {
    return this.#running?.simulation.colliders.bodies.loadOn(collider);
  }

  /**
   * Where a body is at a simulated second. For the next picture, that is `water.pictureTime`. Its own
   * `position` comes back from the GPU a few frames late, which makes a camera that follows something
   * fast stutter. This makes up for that. For a collider of the water, ask `water.poseOf`.
   */
  poseOf(solid: Body | Collider, time: number): Pose {
    const { position, rotation = NO_ROTATION } = solid;
    return this.#running?.simulation.colliders.poseAt(solid, time) ?? { position, rotation };
  }

  /**
   * Reads all grains back from the GPU, for example to save what was dug. That takes a few frames, so
   * it is not for every frame. Not for a `terrain`, which is a surface where nothing happens.
   */
  async readGrains(): Promise<Grains> {
    if (!this.#running) throw new SolidsError('invalid-option', 'The water has not started');
    if (this.#options.terrain) {
      throw new SolidsError('invalid-option', 'readGrains does not work with terrain');
    }
    const { pile, simulation } = this.#running;
    return { ...(await simulation.readGrains()), names: pile.materialNames };
  }

  /** Changes only the given options. */
  setAppearance(options: Pick<AppearanceOptions, 'grain'>): void {
    this.#appearance = { ...this.#appearance, ...options };
    this.#running?.renderer.setAppearance(resolveAppearance(this.#appearance));
  }

  /** Called by the water. */
  attach(host: SolidsHost) {
    if (this.#running) {
      throw new SolidsError('invalid-option', 'This layer is already in use by another tank');
    }
    const performance = resolvePerformance(this.#options.performance);
    const world = host.isEndless ? placeWorld(host, this.#options.world) : null;
    const { tank, tankOrigin, worldSize } = world ?? { ...host, worldSize: undefined };
    const { terrain } = this.#options;
    if (terrain && !world) throw new SolidsError('invalid-option', 'terrain needs an endless sea');
    const pile = new Pile(
      terrain ? { ...this.#options, fill: [] } : this.#options,
      tank,
      performance,
    );
    const land = terrain && toLand(terrain, pile.materials, (name) => pile.materialIndex(name));
    const { cellSize, gridSize, isLooped } = host;
    const steps = stepsPerWaterStep(host, this.#options.performance, performance, pile.height);
    const timeStep = host.timeStep / steps;
    const complete = completeConfig(
      { tank, tankOrigin, cellSize, timeStep, gridSize, isLooped, ...(worldSize && { worldSize }) },
      pile.maxFill,
      performance.stepMargin,
    );
    const config = land ? { ...complete, maxParticles: grainCapacity(land, cellSize) } : complete;
    const { seepage, erosionSpeed } = this.#options;
    const { result, compiled } = compileTogether(host.device, () => {
      const simulation = pile.createSimulation(host.device, config, host.gravity, {
        shared: host,
        stepsPerWaterStep: steps,
        seepage,
        erosionSpeed,
        land,
        seabed: host.seabed ?? undefined,
      });
      const renderer = new SolidsRenderer(
        simulation,
        { kind: 'layer' },
        { ...performance, appearance: resolveAppearance(this.#appearance) },
      );
      return { simulation, renderer };
    });
    const { simulation, renderer } = result;
    const running: Running = { pile, simulation, renderer, time: 0 };
    this.#running = running;

    // The water waits for it, but may fail before that.
    compiled.catch(() => undefined);

    return {
      ready: compiled,
      beginFrame: (encoder: GPUCommandEncoder, frame: SolidsLayerFrame): void => {
        if (world) world.follow(simulation, frame);
        simulation.setGravity(frame.gravity);
        simulation.setStir(frame.stir);
        simulation.borrowColliders(frame.slots);
        simulation.setColliders(this.colliders, frame.elapsed);
        if (land && world) {
          simulation.setFocus(
            this.focus ?? world.middle(simulation),
            findHolds(this.holds, simulation.colliders.slots, frame.slots),
          );
        }
        renderer.setColliders(simulation.colliders.slots, frame.slots);
        const seconds = frame.substeps * host.timeStep;
        running.time += seconds;
        if (!land) pile.emit(simulation, this.#emitterFlow, this.emitters, seconds);
        simulation.beginFrame(encoder);
      },
      substep: (pass: GPUComputePassEncoder): void => {
        for (let i = 1; i <= steps; i++) simulation.substep(pass, i === steps);
      },
      render: (
        encoder: GPUCommandEncoder,
        camera: CameraFrame,
        size: { readonly width: number; readonly height: number },
        ahead: number,
      ) => {
        renderer.setModels(this.models);
        const [color, distance] = renderer.render(encoder, camera, size, ahead * steps);
        simulation.colliders.recordRead(encoder);
        // The frame is submitted before any promise gets its turn.
        void Promise.resolve().then(() => simulation.colliders.finishRead(running.time));
        return { color: color!, distance: distance! };
      },
      // Water right on top of the grains would count as squeezed, and jump up.
      occupies: (x: number, y: number, z: number): boolean =>
        isFilled(pile.layers, x, y, z) || isFilled(pile.layers, x, y - cellSize / 2, z),
      reset: (): void => {
        simulation.clear();
        simulation.colliders.reset();
        pile.pour(simulation);
      },
      destroy: (): void => {
        renderer.destroy();
        simulation.destroy();
        this.#running = null;
      },
    };
  }
}

/** The land in an endless sea, around the window of the water. */
function placeWorld(host: SolidsHost, size: SolidsLayerOptions['world']) {
  if (!size) throw new SolidsError('invalid-option', 'An endless sea needs the size of the world');
  const { cellSize, gridSize, tankOrigin, tank } = host;
  // Both engines store a cell at its place modulo the size of the grid. With the corners a whole
  // number of grids apart, that is the same place.
  const along = (axis: 0 | 2, length: number) => {
    const grid = gridSize[axis];
    const before = Math.ceil((tankOrigin[axis] + length / 2) / (grid * cellSize)) * grid;
    const origin = tankOrigin[axis] - before * cellSize;
    const cells = Math.ceil((length / 2 - origin) / (cellSize * BLOCK_SIZE)) * BLOCK_SIZE;
    return { before, origin, cells: Math.max(cells, grid) };
  };
  const [x, z] = [along(0, size.width), along(2, size.depth)];
  const worldSize: Vec3 = [x.cells, gridSize[1], z.cells];
  return {
    tank: { width: size.width, height: tank.height, depth: size.depth },
    tankOrigin: [x.origin, tankOrigin[1], z.origin] as const,
    worldSize,
    /** Of the window, in metres. */
    middle: ({ origin }: GranularSimulation): readonly [x: number, z: number] => [
      x.origin + (origin[0] + gridSize[0] / 2) * cellSize,
      z.origin + (origin[2] + gridSize[2] / 2) * cellSize,
    ],
    follow(simulation: GranularSimulation, frame: SolidsLayerFrame): void {
      const { gridStart = [0, 0], driftCells = [0, 0] } = frame;
      const [startX, startZ] = [gridStart[0] + x.before, gridStart[1] + z.before];
      if (
        Math.min(startX, startZ) < 0 ||
        startX + gridSize[0] > x.cells ||
        startZ + gridSize[2] > z.cells
      ) {
        throw new SolidsError('invalid-option', 'The detailArea of the water left the world');
      }
      simulation.moveWindow([startX, 0, startZ]);
      simulation.setBorrowedShift([driftCells[0] + x.before, 0, driftCells[1] + z.before]);
    },
  };
}

function findHolds(
  holds: readonly Hold[],
  own: readonly unknown[],
  borrowed: readonly unknown[],
): HeldBox[] {
  return holds.flatMap(({ solid, min, max }) => {
    const index = own.indexOf(solid);
    if (index !== -1) return [{ collider: index, min, max }];
    const other = borrowed.indexOf(solid);
    return other === -1 ? [] : [{ collider: FIRST_BORROWED + other, min, max }];
  });
}

/** How many steps the material takes in each one of the water. */
function stepsPerWaterStep(
  { cellSize, timeStep, gravity, tank }: SolidsHost,
  asked: SolidsLayerOptions['performance'],
  { firmness, stepHeight, stepMargin }: ResolvedPerformance,
  fillHeight: number,
): number {
  if (typeof asked !== 'object' || asked.firmness === undefined) return 1;
  const height = stepHeight === 'fill' ? Math.max(fillHeight, 0.2 * tank.height) : tank.height;
  const longest = stepSeconds({ cellSize, gravity, height, firmness, stepMargin });
  return Math.max(Math.ceil(timeStep / longest - 0.05), 1);
}
