import { describe, expect, it } from 'vitest';
import { LEVERS_AT_REST } from '../../demos/excavator/excavator';
import { Crew } from '../../demos/lake/crew';
import { groundLevel, WATER_LEVEL } from '../../demos/lake/landscape';
import type { PoseMessage, State, Vehicle } from '../../demos/lake/online/protocol';
import { createScene, type Start } from '../../demos/lake/scene';
import { groundFrom, mapGrains, pack, unpack } from '../../demos/lake/terrain';
import { stateOf } from '../../demos/lake/vehicles';
import type { Grains } from '../../src/water';
import { createTank } from './coupled-harness';
import { device } from './harness';

const CELL = 0.32;
const DELAY_MS = 60;

/** The lake as one person sees it. */
async function createLake(driven: Vehicle | null, isHost: boolean, start?: Start) {
  const scene = createScene('low', CELL, start);
  const { land, boats, hulks } = scene;
  const tank = await createTank(scene.water, scene.solids, scene.isTaken);
  const sent: PoseMessage[] = [];
  const crew = new Crew({
    isMine: (vehicle) => vehicle === driven || (isHost && vehicle !== 'workboat'),
    isDriven: (vehicle) => vehicle === driven,
    sendPoses: (time: number, states: ReadonlyMap<Vehicle, State>) =>
      sent.push({ sender: isHost ? 0 : 1, era: 0, time, states }),
  });
  let before = 0;
  return {
    scene,
    crew,
    sent,
    tank,
    async frame(drive: number) {
      const elapsed = tank.water.time - before;
      before = tank.water.time;
      const now = before * 1000;
      const motions = crew.lead(scene, now);
      land.update(isHost ? 'loader' : null, { ...LEVERS_AT_REST, drive }, elapsed, motions);
      for (const name of ['barge', 'dinghy', 'workboat'] as const) {
        const helm = { throttle: name === driven ? drive : 0, rudder: 0 };
        const motion = motions[name];
        if (motion) boats[name].follow(motion, 0, elapsed);
        else boats[name].update(helm, 0, elapsed);
      }
      hulks.update();
      crew.send(scene, now);
      await tank.run(1 / 60);
    },
  };
}

const deepest = (grains: readonly (readonly [number, number, number])[], x: number, z: number) => {
  let top = 0;
  for (const [gx, y, gz] of grains) {
    if (Math.abs(gx - x) < 0.8 && Math.abs(gz - z) < 0.2) top = Math.max(top, y);
  }
  return groundLevel(x, z) - top;
};

describe.skipIf(!device)('an online lake', () => {
  it('looks the same for two people, each with a machine of their own', async () => {
    const [a, b] = [await createLake('loader', true), await createLake('workboat', false)];
    const [startX, , startZ] = a.scene.land.loader.body.position;
    const boatStart = a.scene.boats.workboat.collider.position[0];
    const [own, shown]: [number[], number[]] = [[], []];
    while (a.tank.water.time < 4) {
      const drive = a.tank.water.time > 1.2 ? 0.8 : 0;
      await Promise.all([a.frame(drive), b.frame(drive)]);
      const now = a.tank.water.time * 1000;
      for (const [from, to] of [
        [a, b],
        [b, a],
      ] as const) {
        while (from.sent[0] && from.sent[0].time + DELAY_MS <= now) {
          to.crew.receive(from.sent.shift()!, now);
        }
      }
      own.push(a.scene.land.loader.body.position[0]);
      shown.push(b.scene.land.loader.body.position[0]);
    }
    const [there, here] = [stateOf(a.scene, 'loader'), stateOf(b.scene, 'loader')];
    const grains = await b.tank.grainPositions();
    const boats = [a, b].map(({ scene }) => scene.boats.workboat.collider.position);
    a.tank.destroy();
    b.tank.destroy();

    expect(there.position[0] - startX).toBeGreaterThan(3);
    // It is shown a fifth of a second ago, at up to 5 m/s.
    expect(there.position[0] - here.position[0]).toBeGreaterThan(0);
    expect(there.position[0] - here.position[0]).toBeLessThan(1.3);
    // It moves as evenly as for its driver.
    const largestStep = (places: readonly number[]) =>
      Math.max(...places.slice(1).map((x, i) => Math.abs(x - places[i]!)));
    expect(largestStep(shown)).toBeLessThan(1.15 * largestStep(own));
    // Its wheels press into the soil of someone who only watches it.
    const beside = Math.max(
      deepest(grains, startX + 1, startZ + 1),
      deepest(grains, startX + 1, startZ - 1),
    );
    expect(beside).toBeGreaterThan(deepest(grains, startX + 1, startZ) + 0.03);
    expect(boats[1]![0] - boatStart).toBeGreaterThan(0.5);
    expect(Math.abs(boats[1]![0] - boats[0]![0])).toBeLessThan(0.8);
  });

  it('starts with what others have dug, and with water only where it can get', async () => {
    const { solids, isTaken, water } = createScene('low', CELL);
    const tank = await createTank(water, solids, isTaken);
    await tank.run(0.5);
    const positions = await tank.grainPositions();
    tank.destroy();
    // A pit in the soil far from the lake, a ditch from the beach, and a load on a truck.
    const isPit = (x: number, z: number) => Math.hypot(x + 24, z + 1) < 1.5;
    const isDitch = (x: number, z: number) => Math.abs(z) < 0.8 && x > -16 && x < -9;
    const kept = positions.filter(([x, , z]) => !isPit(x, z) && !isDitch(x, z));
    for (let i = 0; i < 200; i++) kept.push([-10 - (i % 10) * 0.15, 5.2, 12 + i * 0.005]);
    const grains: Grains = {
      positions: new Float32Array(kept.flat()),
      materials: new Uint8Array(kept.length),
      names: ['topsoil'],
    };
    const packed = await pack(mapGrains(grains));
    expect(packed.byteLength).toBeLessThan(20_000);
    const ground = groundFrom((await unpack(packed))!);

    const next = createScene('low', CELL, { ground, states: new Map() });
    const lake = await createTank(next.water, next.solids, next.isTaken);
    await lake.run(1);
    const soil = await lake.grainPositions();
    const drops = await lake.waterPositions();
    lake.destroy();
    const inside = (all: typeof soil, test: typeof isPit) =>
      all.filter(([x, , z]) => test(x, z)).length;
    expect(inside(soil, isPit)).toBeLessThan(0.15 * inside(positions, isPit));
    expect(inside(drops, isPit)).toBeLessThan(20);
    expect(inside(drops, isDitch)).toBeGreaterThan(500);
    expect(Math.abs(soil.length / kept.length - 1)).toBeLessThan(0.05);
    // No boat was thrown out of the water.
    const { dinghy } = next.boats;
    expect(Math.abs(dinghy.collider.position[1] - WATER_LEVEL)).toBeLessThan(0.8);
  });

  it('refuses a map that is not one of this lake', async () => {
    expect(await unpack(new Uint8Array([1, 2, 3]))).toBeNull();
    const huge = new Blob([new Uint8Array(5_000_000)]).stream();
    const bomb = huge.pipeThrough(new CompressionStream('deflate-raw'));
    expect(await unpack(new Uint8Array(await new Response(bomb).arrayBuffer()))).toBeNull();
  });
});
