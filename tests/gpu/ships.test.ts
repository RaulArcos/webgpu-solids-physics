import { expect, it } from 'vitest';
import { Barge, type Helm } from '../../demos/coast/barge';
import { Ship, SHIPS } from '../../demos/testzone/ships';
import {
  DEPTH,
  exposure,
  SEA_LEVEL,
  surface,
  terrainAt,
  WORLD,
  ZONE_SOILS,
} from '../../demos/testzone/zone';
import { createTank } from './coupled-harness';
import { device } from './harness';

/** What the water engine takes on all solids together. */
const MOST_MACHINES = 32;
const CELL = 0.3;
const OPEN_SEA = [-60, -130] as const;

it('has no more propellers and fins than the water engine takes', () => {
  const vessels = [new Barge(), ...Object.values(SHIPS).map((type) => new Ship(type))];
  const machines = vessels.flatMap(({ collider }) => [
    ...(collider.propellers ?? []),
    ...(collider.fins ?? []),
  ]);
  expect(machines.length).toBeLessThanOrEqual(MOST_MACHINES);
});

/** Steers the workboat on the open sea and returns it as it is after that. */
async function sail(course: readonly (Helm & { until: number })[]): Promise<Ship> {
  const ship = new Ship({ ...SHIPS.workboat, berth: OPEN_SEA });
  const window = { width: 30, depth: 24 };
  const tank = await createTank(
    {
      tank: { width: 80, height: 7.5, depth: 70 },
      endless: true,
      seabed: { ...WORLD, height: surface, exposure },
      detailArea: { ...window, center: OPEN_SEA },
      fill: SEA_LEVEL / 7.5,
      particles: (window.width * window.depth * SEA_LEVEL * 4) / CELL ** 3,
      colliders: [ship.collider],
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
      before = time;
      await tank.run(1 / 60);
    }
  }
  tank.destroy();
  return ship;
}

it.skipIf(!device)('steers a ship only with water running past its rudder', async () => {
  const still = await sail([{ throttle: 0, rudder: 1, until: 4 }]);
  expect(Math.abs(still.heading)).toBeLessThan(0.03);
  expect(still.speed).toBeLessThan(0.2);

  const turned = await sail([
    { throttle: 1, rudder: 0, until: 4 },
    { throttle: 1, rudder: 1, until: 6 },
  ]);
  expect(turned.heading).toBeGreaterThan(0.4);
  expect(turned.speed).toBeGreaterThan(3);
});
