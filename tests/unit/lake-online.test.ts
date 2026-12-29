import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  decodeGround,
  decodePoses,
  encodePoses,
  MAX_PEOPLE,
  parseClientMessage,
  type PoseMessage,
  type State,
} from '../../demos/lake/online/protocol';
import { attachRelay } from '../../demos/lake/online/relay';
import { Room } from '../../demos/lake/online/room';
import { Track } from '../../demos/lake/online/track';

const state = (x: number, motion: number[] = []): State => ({
  position: [x, 1, -2],
  rotation: [0, 0.6, 0, 0.8],
  motion,
});

describe('messages', () => {
  it('keep poses to the millimetre', () => {
    const states = new Map([['truck', state(12.3456, [1.5, -20])]] as const);
    const data = new Uint8Array(encodePoses({ sender: 3, era: 7, time: 123_456, states }));
    const message = decodePoses(data)!;
    expect(message).toMatchObject({ sender: 3, era: 7, time: 123_456 });
    const truck = message.states.get('truck')!;
    expect(truck.position[0]).toBeCloseTo(12.346, 6);
    expect(truck.rotation[1]).toBeCloseTo(0.6, 4);
    expect(truck.motion.slice(0, 2)).toEqual([1.5, -20]);
  });

  it('are refused when anything is off', () => {
    const states = new Map([['truck', state(1)]] as const);
    const good = new Uint8Array(encodePoses({ sender: 0, era: 0, time: 0, states }));
    const changed = (at: number, value: number) => good.map((old, i) => (i === at ? value : old));
    expect(decodePoses(good)).not.toBeNull();
    expect(decodePoses(good.slice(0, -1))).toBeNull();
    expect(decodePoses(changed(8, 99))).toBeNull();
    // Not a rotation, and not a number.
    expect(decodePoses(changed(17, 0))).toBeNull();
    const broken = good.slice();
    new DataView(broken.buffer).setFloat32(23, NaN);
    expect(decodePoses(broken)).toBeNull();
    expect(decodePoses(new Uint8Array())).toBeNull();
    expect(decodeGround(new Uint8Array(70_000).fill(2))).toBeNull();
    expect(parseClientMessage('{"type":"take","vehicle":"rocket"}')).toBeNull();
    expect(parseClientMessage('nonsense')).toBeNull();
    expect(parseClientMessage('{"type":"take","vehicle":null,"more":1}')).toEqual({
      type: 'take',
      vehicle: null,
    });
  });
});

describe('Track', () => {
  /** Shows a truck that accelerates, brakes and stops, over a network. In metres per frame. */
  function play(delayOf: (i: number) => number, fps = 60) {
    const clock = 5000;
    const xAt = (time: number) => {
      const t = Math.min(time / 1000, 4);
      return t < 2 ? t ** 2 : 4 + 4 * (t - 2) - (t - 2) ** 2;
    };
    const track = new Track(state(0), clock);
    let next = 0;
    let seed = 1;
    const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
    const waiting: { at: number; time: number; x: number }[] = [];
    let arrived = 0;
    const seen: { x: number; real: number; at: number }[] = [];
    for (let now = 0; now < 5000; now += 1000 / fps) {
      while (next * 33 <= now) {
        // Poses are read back from the GPU, so they are up to 8 ms older than they say.
        const time = next * 33 + random() * 5;
        // Like TCP, nothing overtakes.
        arrived = Math.max(arrived, time + delayOf(next));
        waiting.push({ at: arrived, time, x: xAt(time - random() * 8) });
        next++;
      }
      while (waiting[0] && waiting[0].at <= now) {
        const { at, time, x } = waiting.shift()!;
        track.add(state(x), time, clock + at);
      }
      seen.push({ x: track.at(clock + now)!.position[0], real: xAt(now), at: now });
    }
    const speeds = seen.slice(1).map(({ x }, i) => (x - seen[i]!.x) * fps);
    // From one frame to the next. The truck itself changes by 2 m/s².
    const shaking = speeds.slice(1).map((speed, i) => Math.abs(speed - speeds[i]!));
    return { track, seen, speeds, shaking: shaking.sort((a, b) => a - b) };
  }

  it('moves evenly although poses are measured and arrive unevenly', () => {
    const { shaking, speeds, seen, track } = play((i) => 30 + ((i * 7) % 5) * 6);
    expect(shaking[Math.floor(shaking.length * 0.95)]).toBeLessThan(0.2);
    expect(Math.max(...speeds)).toBeLessThan(4.3);
    expect(Math.min(...speeds)).toBeGreaterThan(-0.05);
    expect(track.delay).toBeLessThan(90);
    expect(seen.at(-1)!.x).toBeCloseTo(8, 2);
  });

  it('gets over a connection that stalls', () => {
    // Every 40th message is held up for a third of a second.
    const { shaking, speeds, seen } = play((i) => 30 + (i % 40 === 39 ? 330 : 0));
    expect(Math.max(...speeds)).toBeLessThan(7);
    expect(shaking[Math.floor(shaking.length * 0.9)]).toBeLessThan(0.25);
    expect(seen.at(-1)!.x).toBeCloseTo(8, 1);
  });

  it('glides from where it was seen to where the new driver has it', () => {
    const track = new Track(state(0), 1000);
    for (let i = 0; i < 20; i++) track.add(state(0.5), i * 33, 1000 + i * 33);
    const steps = Array.from({ length: 40 }, (_, i) => track.at(1016 + i * 16)!.position[0]);
    const jumps = steps.map((x, i) => x - (steps[i - 1] ?? 0));
    expect(Math.max(...jumps)).toBeLessThan(0.08);
    expect(steps.at(-1)).toBeCloseTo(0.5, 1);
  });

  it('gives the same object while nothing moves', () => {
    const track = new Track(state(1), 0);
    for (let i = 0; i < 40; i++) track.add(state(1), i * 33, i * 33 + 20);
    const shown = track.at(900);
    expect(track.at(1000)).toBe(shown);
  });
});

describe('a room', () => {
  let server: Server;
  let url: string;
  const rooms: { room: Room; close: () => void }[] = [];

  beforeEach(async () => {
    server = createServer();
    attachRelay(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  const sockets: WebSocket[] = [];
  const RealSocket = globalThis.WebSocket;
  beforeEach(() => {
    vi.stubGlobal(
      'WebSocket',
      class extends RealSocket {
        constructor(address: string) {
          super(address);
          sockets.push(this);
        }
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const socket of sockets.splice(0)) socket.close();
    rooms.length = 0;
    server.closeAllConnections();
    server.close();
  });

  async function enter(ground: Uint8Array | null = null) {
    const poses: PoseMessage[] = [];
    let resets = 0;
    const room = new Room(url, 'pond', {
      onChange: () => undefined,
      onPoses: (message) => poses.push(message),
      onReset: () => resets++,
      onGroundWanted: () => Promise.resolve(ground),
    });
    await room.connect();
    const socket = sockets.at(-1)!;
    room.isPresent = true;
    return { room, poses, socket, resets: () => resets };
  }
  const until = (check: () => unknown) => vi.waitFor(() => expect(check()).toBeTruthy());

  it('gives a vehicle to one person at a time', async () => {
    const [a, b] = [await enter(), await enter()];
    a.room.take('truck');
    await until(() => b.room.isTaken('truck'));
    b.room.take('truck');
    b.room.take('roller');
    await until(() => a.room.isTaken('roller'));
    expect(a.room.seat).toBe('truck');
    expect(b.room.seat).toBe('roller');
    a.room.take(null);
    await until(() => !b.room.isTaken('truck'));
    expect(a.room.seat).toBeNull();
    b.socket.close();
    await until(() => !a.room.isTaken('roller'));
    expect(a.room.people).toBe(1);
  });

  it('has one owner for everything, and passes on only their poses', async () => {
    const [a, b] = [await enter(), await enter()];
    b.room.take('barge');
    await until(() => !a.room.isMine('barge') && b.room.isMine('barge'));
    expect(a.room.isMine('dinghy')).toBe(true);
    expect(b.room.isMine('dinghy')).toBe(false);
    a.room.sendPoses(
      10,
      new Map([
        ['barge', state(1)],
        ['dinghy', state(2)],
      ] as const),
    );
    await until(() => b.poses.length > 0);
    expect([...b.poses[0]!.states.keys()]).toEqual(['dinghy']);
    // Who looks at another tab cannot look after anything.
    a.room.isPresent = false;
    await until(() => b.room.isMine('dinghy'));
    const late = await enter();
    await until(() => late.poses.length > 0);
    expect(late.poses[0]!.states.get('dinghy')!.position[0]).toBeCloseTo(2);
  });

  it('gets the ground from someone who has it', async () => {
    const ground = new Uint8Array(20_000).map((_, i) => i % 251);
    const a = await enter(ground);
    expect(await a.room.askGround()).toBeNull();
    const b = await enter();
    b.room.isPresent = false;
    expect(await b.room.askGround()).toEqual(ground);
    a.room.isPresent = false;
    await until(() => !a.room.isMine('truck'));
    expect(await b.room.askGround()).toBeNull();
  });

  it('starts again for everyone, and drops what was sent before', async () => {
    const [a, b] = [await enter(), await enter()];
    await until(() => a.room.people === 2);
    b.room.reset();
    await until(() => a.resets() === 1 && b.resets() === 1);
    a.room.sendPoses(5, new Map([['truck', state(3)]] as const));
    await until(() => b.poses.length === 1);
    expect(b.poses[0]!.era).toBe(1);
  });

  it('lets you play alone when it is full or gone, and take part again later', async () => {
    const all = await Promise.all(Array.from({ length: MAX_PEOPLE }, () => enter()));
    const extra = await enter();
    await until(() => extra.room.connection === 'full');
    expect(extra.room.isMine('truck')).toBe(true);
    const { room } = all[0]!;
    room.take('truck');
    await until(() => all[1]!.room.isTaken('truck'));
    sockets[0]!.close();
    await until(() => room.connection === 'lost');
    expect(room.seat).toBe('truck');
    await vi.waitFor(() => expect(room.isOpen && room.seat).toBe('truck'), 4000);
  });
});
