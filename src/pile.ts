import { SolidsError } from './errors';
import { createRandom } from './math/random';
import type { Vec3 } from './math/vec3';
import type { ResolvedPerformance } from './performance';
import {
  PARTICLES_PER_CELL,
  QUALITY_CELLS,
  type Quality,
  type SimulationConfig,
  type TankSize,
} from './simulation/config';
import type { Emitter, EmitterFlow } from './simulation/emitter';
import { GranularSimulation, type SolverOptions } from './simulation/granular-simulation';
import { MAX_MATERIALS, particleBytes } from './simulation/layouts';
import {
  MATERIALS,
  resolveMaterial,
  type Material,
  type MaterialName,
  type MaterialOptions,
} from './simulation/material';
import {
  groundBelow,
  measureLayers,
  restingStrain,
  seedLayers,
  toLayer,
  type Fill,
  type Ground,
  type Layer,
  type Seeds,
} from './simulation/seeding';

/** What the material is and how it starts. Shared by `createSolids` and `createSolidsLayer`. */
export interface PileOptions {
  /** What fills and emitters are made of unless they say otherwise. Defaults to `sand`. */
  material?: string;
  /** Your own materials by name. Up to 8 can be in use, counting the built-in ones you use. */
  materials?: Readonly<Record<string, MaterialName | MaterialOptions>>;
  /**
   * Material at the start: how full the tank is, from 0 to 1, or a list of boxes and landscapes.
   * They should not overlap.
   */
  fill?: number | readonly Fill[];
  /**
   * Solid ground that nothing can dig into, as a height in metres and the material it looks like.
   * Fills start on top of it. Replaces the one that `performance.focus` works out.
   */
  ground?: (x: number, z: number) => { readonly height: number; readonly material?: string };
  /**
   * Most material the tank can ever hold, as a share of its volume. Emitters stop when it is
   * reached.
   */
  maxFill?: number;
  emitters?: SolidsEmitter[];
  /** Whether grains stick to the tank floor or slide on it. Defaults to `rough`. */
  floor?: 'rough' | 'smooth';
  /** Friction between grains and colliders. 0 is ice, 1 is sandpaper. */
  colliderFriction?: number;
  /** Seconds until damp material is mostly dry. `Infinity` keeps it damp. */
  dryingTime?: number;
}

/** A round nozzle that pours material into the tank. */
export interface SolidsEmitter extends Emitter {
  /** Name of a material. Defaults to the `material` option. */
  material?: string;
  /** 0 is dry and 1 is soaked. Defaults to that of the material. */
  wetness?: number;
}

const DEFAULT_FILL = 0.3;
const DEFAULT_MAX_FILL = 0.6;

/** The starting material, worked out from the options once the size of the tank is known. */
export class Pile {
  readonly materials: readonly Material[];
  readonly layers: readonly Layer[];
  readonly ground: Ground | undefined;
  /** Highest point of the starting material in metres. */
  readonly height: number;
  /** Share of the tank it fills, 0 to 1, including the part that is solid ground. */
  readonly share: number;
  readonly #names: readonly string[];
  readonly #options: PileOptions;
  readonly #performance: ResolvedPerformance;
  #seeds: { seeds: Seeds; strain: Float32Array } | null = null;

  constructor(options: PileOptions, tank: TankSize, performance: ResolvedPerformance) {
    const { fill = DEFAULT_FILL, material = 'sand', materials = {}, emitters = [] } = options;
    if (typeof fill === 'number' && !(fill >= 0 && fill <= 1)) {
      throw new SolidsError('invalid-option', 'fill must be between 0 and 1');
    }
    this.#options = options;
    this.#performance = performance;
    const fills: readonly Fill[] =
      typeof fill === 'number' ? (fill > 0 ? [{ height: tank.height * fill }] : []) : fill;

    const used = [material, ...fills.map((part) => part.material ?? material)];
    for (const emitter of emitters) used.push(emitter.material ?? material);
    const wanted = new Set([...used, ...Object.keys(materials)]);
    if (wanted.size > MAX_MATERIALS) {
      throw new SolidsError('invalid-option', `At most ${MAX_MATERIALS} materials can be used`);
    }
    // Any room that is left goes to the built-in ones, so that later emitters can use them.
    this.#names = [...new Set([...wanted, ...Object.keys(MATERIALS)])].slice(0, MAX_MATERIALS);
    this.materials = this.#names.map((name) =>
      resolveMaterial(materials[name] ?? (name as MaterialName)),
    );

    this.layers = fills.map((part) => {
      const index = this.materialIndex(part.material ?? material);
      return toLayer(part, index, tank, this.materials[index]!.wetness);
    });
    const { volume, height } = measureLayers(this.layers);
    this.height = height;
    this.share = volume / (tank.width * tank.height * tank.depth);
    const { ground } = options;
    this.ground = ground
      ? (x, z) => {
          const { height, material: name } = ground(x, z);
          return { height, material: this.materialIndex(name) };
        }
      : performance.focus && groundBelow(this.layers, performance.focus);
  }

  get maxFill(): number {
    return this.#options.maxFill ?? DEFAULT_MAX_FILL;
  }

  /** By index. */
  get materialNames(): readonly string[] {
    return this.#names;
  }

  materialIndex(name = this.#options.material ?? 'sand'): number {
    const index = this.#names.indexOf(name);
    if (index === -1) throw new SolidsError('invalid-option', `Unknown material "${name}"`);
    return index;
  }

  /** Builds the solver, with room for the starting material and up to `maxFill` in total. */
  createSimulation(
    device: GPUDevice,
    config: SimulationConfig,
    gravity: Vec3,
    coupling: Pick<
      SolverOptions,
      'shared' | 'stepsPerWaterStep' | 'seepage' | 'erosionSpeed' | 'land' | 'seabed'
    > = {},
  ): GranularSimulation {
    const { sleep, sleepSpeed, activeLists, sortEvery, packParticles } = this.#performance;
    const seeds = seedLayers(this.layers, config.particleSpacing, createRandom(1), this.ground);
    this.#seeds = { seeds, strain: restingStrain(seeds, this.materials, config, gravity) };

    const roomy = { ...config, maxParticles: Math.max(config.maxParticles, seeds.count) };
    const bytes = roomy.maxParticles * particleBytes(packParticles);
    const { maxStorageBufferBindingSize, maxComputeWorkgroupsPerDimension } = device.limits;
    if (
      bytes > maxStorageBufferBindingSize ||
      roomy.maxParticles > maxComputeWorkgroupsPerDimension * 64
    ) {
      throw new SolidsError('invalid-option', 'This GPU cannot hold that many particles');
    }
    const { floor, colliderFriction, dryingTime } = this.#options;
    return new GranularSimulation(device, roomy, {
      materials: this.materials,
      ground: this.ground,
      floor,
      colliderFriction,
      dryingTime,
      sleep,
      sleepSpeed,
      activeLists,
      sortEvery,
      packParticles,
      ...coupling,
    });
  }

  /** Puts the starting material into an empty simulation. */
  pour(simulation: GranularSimulation): void {
    if (this.#seeds) simulation.addSeeds(this.#seeds.seeds, this.#seeds.strain);
  }

  /** Adds what the emitters let out during `elapsed` seconds. */
  emit(
    simulation: GranularSimulation,
    flow: EmitterFlow,
    emitters: readonly SolidsEmitter[],
    elapsed: number,
  ): void {
    for (const emitter of emitters) {
      if (simulation.room === 0) return;
      const material = this.materialIndex(emitter.material);
      const positions = flow.emit(emitter, elapsed, simulation.config.particleSpacing);
      simulation.addParticles({
        positions,
        material,
        wetness: emitter.wetness ?? this.materials[material]!.wetness,
        velocity: emitter.velocity,
      });
    }
  }
}

export interface DetailOptions {
  /** Detail of the simulation. Higher settings need a faster GPU. */
  quality?: Quality;
  /**
   * Number of particles in the starting material. Replaces `quality` for finer control. More
   * particles also means a finer grid. With `performance.focus`, fewer of them are really used.
   */
  particles?: number;
}

/** Number of grid cells for the wanted detail. */
export function chooseCellCount({ quality = 'medium', particles }: DetailOptions, pile: Pile) {
  if (particles === undefined) {
    if (!(quality in QUALITY_CELLS)) {
      throw new SolidsError('invalid-option', `Unknown quality "${String(quality)}"`);
    }
    return QUALITY_CELLS[quality];
  }
  if (!(particles > 0)) {
    throw new SolidsError('invalid-option', 'particles must be greater than 0');
  }
  if (!(pile.share > 0)) {
    throw new SolidsError('invalid-option', 'particles needs some material to size the grid');
  }
  return particles / (PARTICLES_PER_CELL * pile.share);
}
