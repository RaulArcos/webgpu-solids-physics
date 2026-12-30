import { NOBODY, VEHICLES, type PoseMessage, type State, type Vehicle } from './online/protocol';
import type { Room } from './online/room';
import { Track } from './online/track';

/** Milliseconds between poses of what someone drives, and of the rest. */
const DRIVEN_INTERVAL = 30;
const IDLE_INTERVAL = 95;
/** A vehicle at rest is sent for this long after it stopped, and then only now and then. */
const LINGER_MS = 400;
const REMINDER_MS = 2000;
/** Metres, and radians or metres of its parts, that count as moving. */
const STILL = 0.002;

/** The vehicles of the island that one person sees. Not all of them have to be there. */
export interface Vehicles {
  has(vehicle: Vehicle): boolean;
  /** Puts one there that somebody else has added. */
  summon(vehicle: Vehicle, state: State): void;
  /** Where it is and what its parts do. */
  stateOf(vehicle: Vehicle): State;
  /** Lets it go only where it is told, or gives it back to the physics. */
  guide(vehicle: Vehicle, on: boolean): void;
  /** Moves a guided one. Its parts follow with the next frame. */
  move(vehicle: Vehicle, state: State): void;
}

/** What it needs to know of the room. */
export type Roles = Pick<Room, 'isMine' | 'isDriven' | 'sendPoses'>;

interface Sent {
  state: State;
  time: number;
  movedAt: number;
}

/**
 * Shares the vehicles with the others in the room. Yours are sent to them, and theirs go where they say.
 */
export class Crew {
  readonly #room: Roles;
  readonly #tracks = new Map<Vehicle, Track>();
  readonly #sent = new Map<Vehicle, Sent>();
  /** Where each one was last seen, for an island that starts later. */
  readonly #known = new Map<Vehicle, State>();

  constructor(room: Roles) {
    this.#room = room;
  }

  /** Where the vehicles are, as far as anyone has said. */
  get known(): ReadonlyMap<Vehicle, State> {
    return this.#known;
  }

  receive({ sender, time, states }: PoseMessage, now: number): void {
    for (const [vehicle, state] of states) {
      this.#known.set(vehicle, state);
      if (sender === NOBODY || this.#room.isMine(vehicle)) continue;
      // Without a track, `lead` has yet to note where it was before this.
      this.#tracks.get(vehicle)?.add(state, time, now);
    }
  }

  /** Forgets where everything was. */
  reset(): void {
    this.#tracks.clear();
    this.#sent.clear();
    this.#known.clear();
  }

  /** Call when another island takes over, where nothing is guided yet. */
  leave(): void {
    this.#tracks.clear();
    this.#sent.clear();
  }

  /**
   * Moves the vehicles of the others. Call every frame, before anything else moves. Returns what the
   * parts of each of them do.
   */
  lead(vehicles: Vehicles, now: number): Partial<Record<Vehicle, readonly number[]>> {
    const motions: Partial<Record<Vehicle, readonly number[]>> = {};
    for (const vehicle of VEHICLES) {
      const isMine = this.#room.isMine(vehicle);
      if (!vehicles.has(vehicle)) {
        const known = this.#known.get(vehicle);
        if (isMine || !known) continue;
        vehicles.summon(vehicle, known);
      }
      vehicles.guide(vehicle, !isMine);
      if (isMine) {
        this.#tracks.delete(vehicle);
        continue;
      }
      this.#sent.delete(vehicle);
      let track = this.#tracks.get(vehicle);
      if (!track) {
        track = new Track(vehicles.stateOf(vehicle), now);
        this.#tracks.set(vehicle, track);
      }
      const state = track.at(now) ?? vehicles.stateOf(vehicle);
      vehicles.move(vehicle, state);
      motions[vehicle] = state.motion;
    }
    return motions;
  }

  /** Tells the others about yours. Call every frame, after everything has moved. */
  send(vehicles: Vehicles, now: number): void {
    const due = new Map<Vehicle, State>();
    for (const vehicle of VEHICLES) {
      if (!this.#room.isMine(vehicle) || !vehicles.has(vehicle)) continue;
      const sent = this.#sent.get(vehicle);
      const passed = now - (sent?.time ?? -Infinity);
      if (passed < (this.#room.isDriven(vehicle) ? DRIVEN_INTERVAL : IDLE_INTERVAL)) continue;
      const state = vehicles.stateOf(vehicle);
      const movedAt = !sent || differs(sent.state, state) ? now : sent.movedAt;
      if (now - movedAt > LINGER_MS && passed < REMINDER_MS) continue;
      due.set(vehicle, state);
      this.#sent.set(vehicle, { state, time: now, movedAt });
      this.#known.set(vehicle, state);
    }
    if (due.size > 0) this.#room.sendPoses(now, due);
  }
}

function differs(a: State, b: State): boolean {
  const isApart = (some: readonly number[], others: readonly number[]) =>
    some.some((value, i) => Math.abs(value - others[i]!) > STILL);
  return (
    isApart(a.position, b.position) ||
    isApart(a.rotation, b.rotation) ||
    isApart(a.motion, b.motion)
  );
}
