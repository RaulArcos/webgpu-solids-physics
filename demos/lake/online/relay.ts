import type { Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  decodeGround,
  decodePoses,
  encodeGround,
  encodePoses,
  GROUND,
  isRoomName,
  MAX_GROUND,
  MAX_PEOPLE,
  NOBODY,
  parseClientMessage,
  RELAY_PATH,
  ROOM_FULL,
  VEHICLES,
  type ClientMessage,
  type ServerMessage,
  type State,
  type Vehicle,
} from './protocol.ts';

/** People that stop answering, for example after losing their network, leave after two of these. */
const HEARTBEAT_MS = 10_000;
/** A browser sends about 40. What goes over this is dropped. */
const MAX_MESSAGES_PER_SECOND = 90;
/** Bytes waiting for a slow person. Beyond this they miss poses instead of filling the memory. */
const MAX_BACKLOG = 16 * 1024;
/** How long a seat is kept for someone who looks at another tab. */
const SEAT_KEPT_MS = 30_000;
const RESET_PAUSE_MS = 3000;
/** Bytes of any message that is not the ground. */
const MAX_SMALL = 1024;

export interface RelayOptions {
  /** Pages that may connect, such as `https://example.com`. Any page if left out. */
  readonly origins?: readonly string[];
  readonly maxRooms?: number;
}

interface Person {
  readonly id: number;
  readonly socket: WebSocket;
  /** Their lake is running and on the screen. */
  isPresent: boolean;
  absence?: ReturnType<typeof setTimeout>;
}

/**
 * People at one lake. Everyone simulates all of it, but each vehicle belongs to one of them, and the
 * others show it where that one says it is.
 */
class Room {
  readonly #people = new Map<number, Person>();
  readonly #seats = new Map<Vehicle, number>();
  readonly #states = new Map<Vehicle, State>();
  /** Who waits for the ground, and from whom. */
  readonly #waiting = new Map<number, number>();
  #era = 0;
  #lastReset = -Infinity;

  get isEmpty(): boolean {
    return this.#people.size === 0;
  }

  /** Null if there is no place left. */
  enter(socket: WebSocket): Person | null {
    let id = 0;
    while (this.#people.has(id)) id++;
    if (id >= MAX_PEOPLE) return null;
    const person: Person = { id, socket, isPresent: false };
    this.#people.set(id, person);
    send(person, { type: 'welcome', id, era: this.#era });
    if (this.#states.size > 0) {
      const known = { sender: NOBODY, era: this.#era, time: 0, states: this.#states };
      socket.send(encodePoses(known));
    }
    this.#tellRoom();
    return person;
  }

  leave(person: Person): void {
    clearTimeout(person.absence);
    this.#people.delete(person.id);
    this.#release(person);
    this.#waiting.delete(person.id);
    for (const [asker, helper] of this.#waiting) {
      if (helper !== person.id) continue;
      this.#waiting.delete(asker);
      this.#findGround(this.#people.get(asker)!);
    }
    this.#tellRoom();
  }

  handle(person: Person, message: ClientMessage): void {
    switch (message.type) {
      case 'take':
        // Whoever asks first gets it. The others see it in the list.
        if (message.vehicle && this.#seats.has(message.vehicle)) break;
        this.#release(person);
        if (message.vehicle) this.#seats.set(message.vehicle, person.id);
        break;
      case 'present':
        this.#setPresent(person, message.present);
        break;
      case 'reset': {
        const now = Date.now();
        if (now - this.#lastReset < RESET_PAUSE_MS) return;
        this.#lastReset = now;
        this.#era = (this.#era + 1) % 256;
        this.#states.clear();
        for (const one of this.#people.values()) send(one, { type: 'reset', era: this.#era });
        return;
      }
      case 'ground':
        this.#findGround(person);
        return;
    }
    this.#tellRoom();
  }

  handleData(person: Person, data: Uint8Array): void {
    if (data[0] === GROUND) this.#passGround(person, data);
    else if (data.byteLength <= MAX_SMALL) this.#passPoses(person, data);
  }

  #setPresent(person: Person, isPresent: boolean): void {
    person.isPresent = isPresent;
    clearTimeout(person.absence);
    if (isPresent) return;
    person.absence = setTimeout(() => {
      if (this.#release(person)) this.#tellRoom();
    }, SEAT_KEPT_MS);
  }

  #release({ id }: Person): boolean {
    const seat = [...this.#seats].find(([, driver]) => driver === id);
    return seat !== undefined && this.#seats.delete(seat[0]);
  }

  /** The driver, or whoever has been here longest if there is none. */
  #ownerOf(vehicle: Vehicle): number | null {
    const driver = this.#seats.get(vehicle);
    if (driver !== undefined && this.#people.get(driver)?.isPresent) return driver;
    return [...this.#people.values()].find(({ isPresent }) => isPresent)?.id ?? null;
  }

  #tellRoom(): void {
    const message: ServerMessage = {
      type: 'room',
      people: this.#people.size,
      seats: VEHICLES.map((vehicle) => this.#seats.get(vehicle) ?? null),
      owners: VEHICLES.map((vehicle) => this.#ownerOf(vehicle)),
    };
    for (const person of this.#people.values()) send(person, message);
  }

  #passPoses(person: Person, data: Uint8Array): void {
    const message = decodePoses(data);
    if (message?.era !== this.#era) return;
    // Nobody moves what belongs to someone else, also not in the moment when it changes hands.
    const own = [...message.states].filter(([vehicle]) => this.#ownerOf(vehicle) === person.id);
    if (own.length === 0) return;
    const states = new Map(own);
    for (const [vehicle, state] of own) this.#states.set(vehicle, state);
    const passed = encodePoses({ ...message, sender: person.id, states });
    for (const other of this.#people.values()) {
      if (other === person || other.socket.bufferedAmount > MAX_BACKLOG) continue;
      if (other.socket.readyState === other.socket.OPEN) other.socket.send(passed);
    }
  }

  #findGround(asker: Person): void {
    const helper = [...this.#people.values()].find((one) => one.isPresent && one !== asker);
    if (!helper) {
      send(asker, { type: 'untouched' });
      return;
    }
    this.#waiting.set(asker.id, helper.id);
    send(helper, { type: 'wanted', by: asker.id });
  }

  #passGround(helper: Person, data: Uint8Array): void {
    const message = decodeGround(data);
    if (!message || this.#waiting.get(message.person) !== helper.id) return;
    this.#waiting.delete(message.person);
    this.#people.get(message.person)?.socket.send(encodeGround(helper.id, message.ground));
  }
}

/** Passes on what the people in a room do. It simulates nothing. Rooms exist while someone is in them. */
export function attachRelay(
  server: Pick<Server, 'on'>,
  { origins, maxRooms = 50 }: RelayOptions = {},
): void {
  const rooms = new Map<string, Room>();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_GROUND + 2 });

  server.on('upgrade', (request, stream, head) => {
    const url = new URL(request.url ?? '/', 'http://relay');
    // The dev server has WebSockets of its own. A proxy may leave its own folder in front.
    if (!url.pathname.endsWith(RELAY_PATH)) return;
    const refuse = (status: string) =>
      stream.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    if (origins && !origins.includes(request.headers.origin ?? '')) return refuse('403 Forbidden');
    const name = url.searchParams.get('room');
    if (!isRoomName(name)) return refuse('400 Bad Request');
    if (!rooms.has(name) && rooms.size >= maxRooms) return refuse('503 Service Unavailable');
    sockets.handleUpgrade(request, stream, head, (socket) => {
      const room = rooms.get(name) ?? new Room();
      rooms.set(name, room);
      join(room, socket, () => {
        if (room.isEmpty && rooms.get(name) === room) rooms.delete(name);
      });
    });
  });
}

function join(room: Room, socket: WebSocket, onLeave: () => void): void {
  // Broken connections also close, and that is where they are cleaned up.
  socket.on('error', () => undefined);
  const person = room.enter(socket);
  if (!person) {
    socket.close(ROOM_FULL, 'Room is full');
    return;
  }

  let second = 0;
  let messages = 0;
  socket.on('message', (raw, isBinary) => {
    const now = Math.floor(Date.now() / 1000);
    if (now !== second) {
      second = now;
      messages = 0;
    }
    if (++messages > MAX_MESSAGES_PER_SECOND) return;
    // With the default settings of ws, a message is always one Buffer.
    const data = raw as Buffer;
    if (isBinary) {
      room.handleData(person, data);
      return;
    }
    const message = data.byteLength <= MAX_SMALL ? parseClientMessage(data.toString()) : null;
    if (message) room.handle(person, message);
  });

  let isAlive = true;
  socket.on('pong', () => (isAlive = true));
  const heartbeat = setInterval(() => {
    if (!isAlive) return socket.terminate();
    isAlive = false;
    socket.ping();
  }, HEARTBEAT_MS);

  socket.on('close', () => {
    clearInterval(heartbeat);
    room.leave(person);
    onLeave();
  });
}

function send({ socket }: Person, message: ServerMessage): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
}
