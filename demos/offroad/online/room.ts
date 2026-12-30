import {
  decodePoses,
  encodePoses,
  RELAY_PATH,
  ROOM_FULL,
  VEHICLES,
  type ClientMessage,
  type PerVehicle,
  type PoseMessage,
  type ServerMessage,
  type State,
  type Vehicle,
} from './protocol';

/** Twice as long after each attempt, up to the longest. */
const RETRY_MS = 1000;
const LONGEST_RETRY_MS = 16_000;
/** Start without the others if the relay takes longer than this. */
const PATIENCE_MS = 2500;

/** It is `off` until someone wants to meet others. */
export type Connection = 'off' | 'connecting' | 'open' | 'full' | 'lost';

/** What the page wants to know about. */
export interface RoomEvents {
  /** Someone came, left or changed seats, or the connection did. */
  onChange(): void;
  onPoses(message: PoseMessage): void;
  /** Someone starts again, for everyone. */
  onReset(): void;
}

const nobody = (): (number | null)[] => VEHICLES.map(() => null);

/**
 * The people on one island, and who of them drives what. Without a connection you are alone there, and everything
 * is yours.
 */
export class Room {
  connection: Connection = 'off';
  people = 1;
  readonly #relay: string;
  #url = '';
  readonly #events: RoomEvents;
  #socket: WebSocket | null = null;
  #id = 0;
  #era = 0;
  #seats: PerVehicle = nobody();
  #owners: PerVehicle = nobody();
  /** The seat that you want to have, also after a lost connection. */
  #wish: Vehicle | null = null;
  #isPresent = false;
  #retry = RETRY_MS;

  constructor(relay: string, events: RoomEvents) {
    this.#relay = relay;
    this.#events = events;
  }

  get isOpen(): boolean {
    return this.connection === 'open';
  }

  /** What you drive. */
  get seat(): Vehicle | null {
    if (!this.isOpen) return this.#wish;
    return VEHICLES[this.#seats.indexOf(this.#id)] ?? null;
  }

  isTaken(vehicle: Vehicle): boolean {
    const driver = this.#seats[VEHICLES.indexOf(vehicle)] ?? null;
    return this.isOpen && driver !== null && driver !== this.#id;
  }

  isDriven(vehicle: Vehicle): boolean {
    return this.isTaken(vehicle) || this.seat === vehicle;
  }

  /** Whether your simulation decides where it is. */
  isMine(vehicle: Vehicle): boolean {
    if (!this.isOpen) return true;
    const owner = this.#owners[VEHICLES.indexOf(vehicle)] ?? null;
    return owner === this.#id || (owner === null && this.people === 1);
  }

  /** Resolves once connected, or when it is time to start alone. Keeps trying in that case. */
  connect(name: string): Promise<void> {
    this.#url = `${this.#relay}${RELAY_PATH}?room=${name}`;
    this.connection = 'connecting';
    this.#events.onChange();
    return new Promise((resolve) => {
      setTimeout(resolve, PATIENCE_MS);
      this.#open(resolve);
    });
  }

  take(vehicle: Vehicle | null): void {
    this.#wish = vehicle;
    if (this.isOpen) this.#send({ type: 'take', vehicle });
    else this.#events.onChange();
  }

  /** Whether the island is running and on the screen. */
  set isPresent(value: boolean) {
    if (value === this.#isPresent) return;
    this.#isPresent = value;
    this.#send({ type: 'present', present: value });
  }

  /** Starts again for everyone. */
  reset(): void {
    if (this.isOpen) this.#send({ type: 'reset' });
    else this.#events.onReset();
  }

  sendPoses(time: number, states: ReadonlyMap<Vehicle, State>): void {
    if (!this.isOpen || this.people < 2) return;
    this.#socket?.send(encodePoses({ sender: this.#id, era: this.#era, time, states }));
  }

  #open(onSettled: () => void): void {
    const socket = new WebSocket(this.#url);
    socket.binaryType = 'arraybuffer';
    this.#socket = socket;
    socket.addEventListener('message', ({ data }: MessageEvent<string | ArrayBuffer>) => {
      if (typeof data !== 'string') {
        this.#receiveData(new Uint8Array(data));
        return;
      }
      const message = JSON.parse(data) as ServerMessage;
      this.#receive(message);
      if (message.type === 'room') onSettled();
    });
    socket.addEventListener('close', ({ code }) => {
      this.connection = code === ROOM_FULL ? 'full' : 'lost';
      this.people = 1;
      onSettled();
      this.#events.onChange();
      if (code === ROOM_FULL) return;
      setTimeout(() => this.#open(onSettled), this.#retry);
      this.#retry = Math.min(this.#retry * 2, LONGEST_RETRY_MS);
    });
  }

  #receive(message: ServerMessage): void {
    switch (message.type) {
      case 'welcome':
        this.#id = message.id;
        this.#era = message.era;
        this.#retry = RETRY_MS;
        this.#send({ type: 'present', present: this.#isPresent });
        if (this.#wish) this.#send({ type: 'take', vehicle: this.#wish });
        break;
      case 'room':
        this.connection = 'open';
        this.people = message.people;
        this.#seats = message.seats;
        this.#owners = message.owners;
        this.#events.onChange();
        break;
      case 'reset':
        this.#era = message.era;
        this.#events.onReset();
        break;
    }
  }

  #receiveData(data: Uint8Array): void {
    const message = decodePoses(data);
    if (message?.era === this.#era) this.#events.onPoses(message);
  }

  #send(message: ClientMessage): void {
    if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
  }
}
