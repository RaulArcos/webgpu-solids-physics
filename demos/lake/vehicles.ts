import type { Barge } from '../coast/barge';
import { isOnLand, type LandFleet } from '../testzone/fleet';
import type { Ship } from '../testzone/ships';
import type { State, Vehicle } from './online/protocol';

export interface Vehicles {
  readonly land: LandFleet;
  readonly boats: { readonly barge: Barge; readonly dinghy: Ship; readonly workboat: Ship };
}

const poseOf = ({ land, boats }: Vehicles, vehicle: Vehicle) =>
  isOnLand(vehicle) ? land[vehicle].body : boats[vehicle].collider;

/** Where it is and what its parts do. */
export function stateOf(vehicles: Vehicles, vehicle: Vehicle): State {
  const { land, boats } = vehicles;
  const { position, rotation = [0, 0, 0, 1] } = poseOf(vehicles, vehicle);
  const { motion } = isOnLand(vehicle) ? land[vehicle] : boats[vehicle];
  return { position, rotation, motion };
}

/** Lets it go only where it is told, or gives it back to the physics. */
export function guide({ land, boats }: Vehicles, vehicle: Vehicle, on: boolean): void {
  if (isOnLand(vehicle)) land[vehicle].body.guided = on;
  else boats[vehicle].hold(on);
}

/** Moves a guided one. Its parts follow with the next `update` or `follow`. */
export function move(vehicles: Vehicles, vehicle: Vehicle, { position, rotation }: State): void {
  const pose = poseOf(vehicles, vehicle);
  pose.position = position;
  pose.rotation = rotation;
}

/** Puts it somewhere before the lake starts. */
export function putDown(vehicles: Vehicles, vehicle: Vehicle, state: State): void {
  const { land, boats } = vehicles;
  move(vehicles, vehicle, state);
  // As if it took a second to get there, so nothing on it moves fast.
  if (isOnLand(vehicle)) land[vehicle].follow(state.motion, 1);
  else boats[vehicle].follow(state.motion, 0, 1);
}
