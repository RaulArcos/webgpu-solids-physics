/**
 * What the browsers and the relay say to each other. Used by both, so there is no DOM in here.
 *
 * Poses go many times a second and are binary. Everything else is rare, and JSON.
 */

export const RELAY_PATH = '/relay';
export const MAX_PEOPLE = 12;
/** Closes a connection to a room that has no place left. */
export const ROOM_FULL = 4000;

export const VEHICLES = [
  'excavator',
  'truck',
  'bulldozer',
  'loader',
  'roller',
  'buggy',
  'racer',
  'barge',
  'dinghy',
  'workboat',
  'catamaran',
  'fireboat',
  'freighter',
  'container',
  'frigate',
  'hopper',
] as const;
export type Vehicle = (typeof VEHICLES)[number];

export type ClientMessage =
  /** Asks for a seat and gives up the last one. Null only gives it up. */
  | { readonly type: 'take'; readonly vehicle: Vehicle | null }
  /** Whether the island is running and on the screen, so that others can rely on it. */
  | { readonly type: 'present'; readonly present: boolean }
  /** Starts again for everyone. */
  | { readonly type: 'reset' };

/** Numbers of people in the order of `VEHICLES`. */
export type PerVehicle = readonly (number | null)[];

export type ServerMessage =
  | { readonly type: 'welcome'; readonly id: number; readonly era: number }
  | {
      readonly type: 'room';
      readonly people: number;
      /** Who drives. */
      readonly seats: PerVehicle;
      /** Whose simulation counts. Somebody also has to look after those without a driver. */
      readonly owners: PerVehicle;
    }
  | { readonly type: 'reset'; readonly era: number };

/** Where a vehicle is and what its parts do. */
export interface State {
  /** In metres. */
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
  /** Up to `MOTIONS` numbers whose meaning only the vehicle knows. */
  readonly motion: readonly number[];
}

export interface PoseMessage {
  readonly sender: number;
  /** Goes up with every restart, so what was sent before one can be told apart. */
  readonly era: number;
  /** Milliseconds on the clock of the sender. */
  readonly time: number;
  readonly states: ReadonlyMap<Vehicle, State>;
}

export const POSES = 1;
/** Sender of what the relay remembers, for those who come in. */
export const NOBODY = 255;

const MOTIONS = 6;
const HEADER = 8;
const STATE = 1 + 3 * 4 + 4 * 2 + MOTIONS * 4;
const MOST = 32_767;
/** Metres from the middle, which no island reaches. */
const FURTHEST = 1000;

export function encodePoses({ sender, era, time, states }: PoseMessage): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(HEADER + states.size * STATE));
  view.setUint8(0, POSES);
  view.setUint8(1, sender);
  view.setUint8(2, era);
  view.setUint32(4, time);
  let at = HEADER;
  const short = (value: number, unit: number) => {
    view.setInt16(at, Math.max(Math.min(Math.round(value * unit), MOST), -MOST));
    at += 2;
  };
  const float = (value: number) => {
    view.setFloat32(at, value);
    at += 4;
  };
  for (const [vehicle, { position, rotation, motion }] of states) {
    view.setUint8(at++, VEHICLES.indexOf(vehicle));
    for (const value of position) float(value);
    for (const value of rotation) short(value, MOST);
    for (let i = 0; i < MOTIONS; i++) float(motion[i] ?? 0);
  }
  return view.buffer;
}

/** Null if anything is off. */
export function decodePoses(data: Uint8Array): PoseMessage | null {
  const count = (data.byteLength - HEADER) / STATE;
  if (data[0] !== POSES || !Number.isInteger(count) || count < 0) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const states = new Map<Vehicle, State>();
  let at = HEADER;
  const short = (unit: number) => {
    at += 2;
    return view.getInt16(at - 2) / unit;
  };
  const float = () => {
    at += 4;
    return view.getFloat32(at - 4);
  };
  for (let n = 0; n < count; n++) {
    const vehicle = VEHICLES[view.getUint8(at++)];
    if (!vehicle || states.has(vehicle)) return null;
    const position = [float(), float(), float()] as const;
    if (!position.every((value) => Math.abs(value) < FURTHEST)) return null;
    const rotation = [short(MOST), short(MOST), short(MOST), short(MOST)] as const;
    // It is one, but for rounding.
    if (Math.abs(Math.hypot(...rotation) - 1) > 0.01) return null;
    const motion = Array.from({ length: MOTIONS }, float);
    if (!motion.every(Number.isFinite)) return null;
    states.set(vehicle, { position, rotation, motion });
  }
  return { sender: view.getUint8(1), era: view.getUint8(2), time: view.getUint32(4), states };
}

export function isRoomName(room: string | null): room is string {
  return room !== null && /^[a-z0-9-]{1,32}$/.test(room);
}

export const isVehicle = (value: unknown): value is Vehicle =>
  (VEHICLES as readonly unknown[]).includes(value);

/** Checks a message from a browser, keeping only the known fields. Null if anything is off. */
export function parseClientMessage(text: string): ClientMessage | null {
  let message: unknown;
  try {
    message = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof message !== 'object' || message === null) return null;
  const { type, vehicle, present } = message as Record<string, unknown>;
  if (type === 'take' && (vehicle === null || isVehicle(vehicle))) return { type, vehicle };
  if (type === 'present' && typeof present === 'boolean') return { type, present };
  if (type === 'reset') return { type };
  return null;
}
