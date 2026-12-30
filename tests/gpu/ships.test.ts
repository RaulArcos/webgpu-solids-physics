import { expect, it } from 'vitest';
import { Barge, type Helm } from '../../demos/coast/barge';
import { Ship, SHIPS, type ShipName } from '../../demos/testzone/ships';
import {
  DEPTH,
  exposure,
  SEA_LEVEL,
  surface,
  terrainAt,
  WORLD,
  ZONE_SOILS,
} from '../../demos/testzone/zone';
import { rotateVector } from '../../src/math/quaternion';
import { createTank } from './coupled-harness';
import { device } from './harness';

/** What the water engine takes on all solids together. */
const MOST_MACHINES = 64;
const CELL = 0.3;
const OPEN_SEA = [-60, -130] as const;
const SEA = { level: SEA_LEVEL, ground: surface };

it('has no more propellers and fins than the water engine takes', () => {
  const vessels = [new Barge(), ...Object.values(SHIPS).map((type) => new Ship(type, SEA))];
  const machines = vessels.flatMap(({ collider }) => [
    ...(collider.propellers ?? []),
    ...(collider.fins ?? []),
  ]);
  expect(machines.length).toBeLessThanOrEqual(MOST_MACHINES);
});

/** Steers a ship on the open sea and returns it as it is after that. */
async function sail(
  name: ShipName,
  course: readonly (Helm & { until: number })[],
  spray = false,
): Promise<Ship> {
  const ship = new Ship({ ...SHIPS[name], berth: OPEN_SEA }, SEA);
  const window = { width: 44, depth: 26 };
  const tank = await createTank(
    {
      tank: { width: 80, height: 7.5, depth: 70 },
      endless: true,
      seabed: { ...WORLD, height: surface, exposure },
      detailArea: { ...window, center: OPEN_SEA },
      fill: SEA_LEVEL / 7.5,
      particles: (window.width * window.depth * SEA_LEVEL * 4) / CELL ** 3,
      colliders: [ship.collider],
      emitters: ship.cannon ? [ship.cannon.emitter] : [],
      performance: { maxWaterDepth: 2.6 },
    },
    {
      world: WORLD,
      materials: ZONE_SOILS,
      material: 'topsoil',
      terrain: { at: terrainAt, seaLevel: SEA_LEVEL, depth: DEPTH },
      performance: { stepHeight: 'tank' },
    },
  );
  let before = 0;
  for (const { until, ...helm } of course) {
    while (tank.water.time < until) {
      const { time } = tank.water;
      const [x, , z] = ship.position;
      tank.water.detailCenter = [x, z];
      ship.update(helm, 0, time - before);
      ship.cannon?.update({ turn: 0, raise: 0, spray }, time - before);
      before = time;
      await tank.run(1 / 60);
    }
  }
  tank.destroy();
  return ship;
}

it.skipIf(!device)('steers a ship only with water running past its rudder', async () => {
  const still = await sail('workboat', [{ throttle: 0, rudder: 1, until: 4 }]);
  expect(Math.abs(still.heading)).toBeLessThan(0.03);
  expect(still.speed).toBeLessThan(0.2);

  const turned = await sail('workboat', [
    { throttle: 1, rudder: 0, until: 4 },
    { throttle: 1, rudder: 1, until: 6 },
  ]);
  expect(turned.heading).toBeGreaterThan(0.4);
  expect(turned.speed).toBeGreaterThan(3);
  // It leans in a hard turn, but not so far that it would take on water.
  expect(rotateVector(turned.collider.rotation!, [0, 1, 0])[1]).toBeGreaterThan(0.93);
});

it.skipIf(!device)('turns a ship on the spot with propellers on both sides', async () => {
  const ship = await sail('freighter', [{ throttle: 0, rudder: 1, until: 6 }]);
  expect(ship.heading).toBeGreaterThan(0.1);
  expect(ship.speed).toBeLessThan(0.4);
});

it.skipIf(!device)('pushes a fireboat back with its own jet', async () => {
  const push = async (spray: boolean) => {
    const boat = await sail('fireboat', [{ throttle: 0.001, rudder: 0, until: 4 }], spray);
    return boat.position[0] - OPEN_SEA[0];
  };
  expect(await push(true)).toBeLessThan((await push(false)) - 0.5);
});

// Nothing holds the bow down or up but the water and where the weight is.
it.skipIf(!device).each(['frigate', 'hopper'] as const)(
  'keeps the %s level at speed',
  async (name) => {
    const ship = await sail(name, [{ throttle: 1, rudder: 0, until: 7 }]);
    const nose = rotateVector(ship.collider.rotation!, [1, 0, 0])[1];
    expect(ship.speed).toBeGreaterThan(2);
    expect(Math.abs(nose)).toBeLessThan(0.08);
    expect(Math.abs(ship.heading)).toBeLessThan(0.1);
  },
);
