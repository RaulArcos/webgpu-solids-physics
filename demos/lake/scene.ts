import type { Vec3 } from 'webgpu-solids-physics';
import {
  createSolidsLayer,
  type SolidsLayer,
  type SolidsLayerOptions,
} from 'webgpu-solids-physics/water';
import type { WaterExtension, WaterOptions } from 'webgpu-water-physics';
import { Barge } from '../coast/barge';
import type { Detail } from '../coast/detail';
import { Excavator } from '../excavator/excavator';
import { ExcavatorLooks } from '../excavator/looks';
import { Truck } from '../island/truck';
import { Bulldozer } from '../testzone/bulldozer';
import { LandFleet } from '../testzone/fleet';
import { Hulks } from '../testzone/hulks';
import { Loader } from '../testzone/loader';
import { Roller } from '../testzone/roller';
import { Ship, SHIPS } from '../testzone/ships';
import {
  bedrock,
  BERTHS,
  FLOOD,
  groundLevel,
  LAKE_SOILS,
  onGround,
  PLACES,
  TANK,
  VOLUME,
  WATER_LEVEL,
} from './landscape';
import type { State, Vehicle } from './online/protocol';
import { UNTOUCHED, type Ground } from './terrain';
import { putDown } from './vehicles';

/** Metres along each side of a grid cell. Grains and drops are a bit more than half as large. */
export const CELL_SIZE: Readonly<Record<Detail, number>> = {
  low: 0.25,
  medium: 0.21,
  high: 0.18,
  ultra: 0.155,
};
const PARTICLES_PER_CELL = 4;
/** Share of the tank that there is room for. The rest is air. */
const MOST_GRAINS = 0.16;
const MOST_WATER = 0.17;

/** How the lake is when it starts, if others were there before. */
export interface Start {
  readonly ground: Ground;
  /** Vehicles that are not where they always start. */
  readonly states: ReadonlyMap<Vehicle, State>;
}

export const FROM_SCRATCH: Start = { ground: UNTOUCHED, states: new Map() };

/** Everything in and around the lake, before it is put into a tank. */
export function createScene(
  detail: Detail,
  cellSize = CELL_SIZE[detail],
  { ground, states }: Start = FROM_SCRATCH,
  keepSwirls = false,
) {
  const waters = { level: WATER_LEVEL, ground: groundLevel };
  const barge = new Barge({ berth: BERTHS.barge, seaLevel: WATER_LEVEL, ground: groundLevel });
  const dinghy = new Ship({ ...SHIPS.dinghy, berth: BERTHS.dinghy }, waters);
  const workboat = new Ship({ ...SHIPS.workboat, berth: BERTHS.workboat }, waters);
  const truck = new Truck(onGround(PLACES.truck));
  const bulldozer = new Bulldozer(onGround(PLACES.bulldozer));
  const loader = new Loader(onGround(PLACES.loader));
  const roller = new Roller(onGround(PLACES.roller));
  const excavator = new Excavator(onGround(PLACES.excavator), [barge, truck], 1.6);
  const looks = new ExcavatorLooks(excavator);
  const land = new LandFleet({ excavator, looks, truck, bulldozer, loader, roller });
  const boats = { barge, dinghy, workboat };
  for (const [vehicle, state] of states) putDown({ land, boats }, vehicle, state);
  const hulks = new Hulks(land);

  const isSlow = detail === 'low';
  const solids: SolidsLayerOptions = {
    materials: LAKE_SOILS,
    material: 'topsoil',
    fill: ground.layers,
    ground: bedrock,
    maxFill: MOST_GRAINS,
    dryingTime: Infinity,
    // Small waves may lick at the beach without waking all of it.
    erosionSpeed: 1.2,
    performance: {
      preset: isSlow ? 'fast' : 'balanced',
      stepHeight: 'fill',
      firmness: 3,
      sleepSpeed: 0.1,
      halfSurface: detail !== 'ultra',
    },
    colliders: land.colliders,
    models: [...land.models, ...Object.values(boats).map((boat) => boat.model)],
  };
  const layer: SolidsLayer = createSolidsLayer(solids);
  // What starts inside of a hull or a machine would burst out of it.
  const isTaken = (point: Vec3) =>
    !ground.isWet(point[0], point[2]) ||
    hulks.covers(point) ||
    Object.values(boats).some((boat) =>
      boat
        .toLocal(point)
        .every((value, axis) => value > boat.min[axis]! && value < boat.max[axis]!),
    );
  const water: WaterOptions = {
    tank: TANK,
    fill: [FLOOD],
    particles: (VOLUME * PARTICLES_PER_CELL) / cellSize ** 3,
    maxFill: MOST_WATER,
    interaction: { stir: false },
    appearance: {
      waterColor: '#4aa3b4',
      clarity: 5,
      foam: 0.7,
      foamSpeed: 2,
      floorColor: '#8d7a5c',
    },
    performance: {
      preset: isSlow ? 'speed' : 'balanced',
      keepSwirls,
      reflections: true,
      maxWaterDepth: 3.4,
      surfaceScale: detail === 'ultra' ? 1 : isSlow ? 0.5 : 0.75,
      causticsInterval: 3,
      maxFoam: isSlow ? 2 ** 15 : 2 ** 17,
      targetFps: 45,
      minPixelRatio: 0.6,
    },
    colliders: [barge.collider, dinghy.collider, workboat.collider, ...hulks.colliders],
    extensions: [leaveFree(layer, isTaken)],
  };
  return { water, solids, layer, isTaken, hulks, land, boats };
}

/** Keeps the water at the start out of more places than those with soil. */
const leaveFree = (layer: SolidsLayer, isTaken: (point: Vec3) => boolean): WaterExtension => ({
  attach: (host) => {
    const attached = layer.attach(host);
    const occupies = (x: number, y: number, z: number) =>
      attached.occupies(x, y, z) || isTaken([x, y, z]);
    return { ...attached, occupies };
  },
});

export type Scene = ReturnType<typeof createScene>;
