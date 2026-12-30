import type { MaterialOptions, Model } from 'webgpu-solids-physics';
import type { TerrainPoint } from 'webgpu-solids-physics/water';
import type { Place } from '../shared/shapes';
import type { LandMachine } from './fleet';
import type { Lap } from './lap';
import type { ShipName } from '../vehicles/ships';

/** Somewhere to put a machine down: its place, that of the truck, and which way both of them face. */
export type Spot = readonly [machine: Place, truck: Place, heading: number];

/** A world with everything that is in it at the start. The same page can show any of them. */
export interface Level {
  /** Metres of all of it. */
  readonly world: { readonly width: number; readonly depth: number };
  /** Metres that the tank is high. The hills have to end well below that. */
  readonly height: number;
  readonly seaLevel: number;
  /** Metres that anybody can dig down. */
  readonly depth: number;
  readonly soils: Readonly<Record<string, MaterialOptions>>;
  /** Height of the untouched surface in metres above the floor of the sea. */
  readonly surface: (x: number, z: number) => number;
  readonly terrainAt: (x: number, z: number) => TerrainPoint;
  /** Share of the waves from the open sea that get to a place. */
  readonly exposure: (x: number, z: number) => number;
  /** Named as in the texts. */
  readonly places: Readonly<Record<string, Spot>>;
  /** Where the machines on land start. */
  readonly lineUp: Readonly<Record<LandMachine, Place>>;
  /** Metres ahead of a spot, and to its right, for machines that go beside it. */
  readonly beside: Readonly<Partial<Record<LandMachine, Place>>>;
  /** The boats that are there, and where they are moored. */
  readonly berths: Readonly<Partial<Record<ShipName | 'barge', Place>>>;
  /** What stands there and never moves. Its shape has to be part of the `surface` as well. */
  readonly models: readonly Model[];
  readonly first: LandMachine;
  /** The middle of the view of all of it, and how much of it one sees. */
  readonly overview: { readonly target: Place; readonly zoom: number };
  /** For levels with a course to race on. */
  readonly startLap?: () => Lap;
}
