import { expect, it } from 'vitest';
import { Barge, type Helm } from '../../demos/coast/barge';
import { Ship, SHIPS, type ShipName } from '../../demos/vehicles/ships';
import { Boundary } from '../../demos/offroad/boundary';
import type { Place } from '../../demos/shared/shapes';
import { rotateVector } from '../../src/math/quaternion';
import { createTank } from './coupled-harness';
import { device } from './harness';
import { AT_SEA, DEPTH, exposure, SEA_LEVEL, SOILS, surface, terrainAt, WORLD } from './open-sea';

/** What the water engine takes on all solids together. */
const MOST_MACHINES = 96;
const CELL = 0.3;
const SEA = { level: SEA_LEVEL, ground: surface };

it('has no more propellers and fins than the water engine takes', () => {
  const vessels = [new Barge(), ...Object.values(SHIPS).map((type) => new Ship(type, SEA))];
  const machines = vessels.flatMap(({ collider }) => [
    ...(collider.propellers ?? []),
    ...(collider.fins ?? []),
  ]);
  expect(machines.length).toBeLessThanOrEqual(MOST_MACHINES);
});

/** As high as they are on the island at first. */
const WAVES = [
  { height: 0.22, length: 15, direction: [0.35, 1] },
  { height: 0.12, length: 9.4, direction: [-0.3, 1] },
  { height: 0.07, length: 6.1, direction: [0.9, 0.7] },
] as const;

interface Trip {
  readonly spray?: boolean;
  readonly hasWaves?: boolean;
  readonly from?: Place;
  /** Called in every frame, once the ship has set its own forces. */
  readonly guide?: (ship: Ship) => void;
}

/** Steers a ship on the open sea and returns it as it is after that. */
async function sail(
  name: ShipName,
  course: readonly (Helm & { until: number })[],
  { spray = false, hasWaves = false, from = AT_SEA, guide }: Trip = {},
): Promise<Ship> {
  const ship = new Ship({ ...SHIPS[name], berth: from }, SEA);
  const window = { width: 44, depth: 26 };
  const tank = await createTank(
    {
      tank: { width: 80, height: 7.5, depth: 70 },
      endless: true,
      seabed: { ...WORLD, height: surface, exposure },
      detailArea: { ...window, center: from },
      fill: SEA_LEVEL / 7.5,
      particles: (window.width * window.depth * SEA_LEVEL * 4) / CELL ** 3,
      colliders: [ship.collider],
      emitters: ship.cannon ? [ship.cannon.emitter] : [],
      performance: { maxWaterDepth: 2.6 },
      ...(hasWaves && { swell: WAVES }),
    },
    {
      world: WORLD,
      materials: SOILS,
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
      // The simulated part has to stay inside of the world.
      tank.water.detailCenter = [Math.min(x, (WORLD.width - window.width) / 2 - 1), z];
      ship.update(helm, 0, time - before);
      ship.cannon?.update({ turn: 0, raise: 0, spray }, time - before);
      before = time;
      guide?.(ship);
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
    const boat = await sail('fireboat', [{ throttle: 0.001, rudder: 0, until: 4 }], { spray });
    return boat.position[0] - AT_SEA[0];
  };
  expect(await push(true)).toBeLessThan((await push(false)) - 0.5);
});

it.skipIf(!device)('lets a racing catamaran turn hard at speed without falling over', async () => {
  const straight = await sail('catamaran', [{ throttle: 1, rudder: 0, until: 4.5 }]);
  expect(straight.speed).toBeGreaterThan(22);
  const turned = await sail('catamaran', [
    { throttle: 1, rudder: 0, until: 4 },
    { throttle: 1, rudder: 1, until: 5.8 },
  ]);
  expect(turned.heading).toBeGreaterThan(0.6);
  expect(rotateVector(turned.collider.rotation!, [0, 1, 0])[1]).toBeGreaterThan(0.7);
});

it.skipIf(!device).each(['catamaran', 'dinghy', 'workboat', 'fireboat'] as const)(
  'keeps the %s on the water and upright from one hard turn into the next',
  async (name) => {
    const rest = new Ship({ ...SHIPS[name], berth: AT_SEA }, SEA).position[1];
    let [lean, leap] = [0, 0];
    await sail(
      name,
      [
        { throttle: 1, rudder: 0, until: 3.5 },
        { throttle: 1, rudder: 1, until: 5.5 },
        { throttle: 1, rudder: -1, until: 7.5 },
      ],
      {
        hasWaves: true,
        guide: ({ collider, position }) => {
          lean = Math.max(lean, Math.abs(rotateVector(collider.rotation!, [0, 0, 1])[1]));
          leap = Math.max(leap, position[1] - rest);
        },
      },
    );
    expect(lean).toBeLessThan(0.35);
    expect(leap).toBeLessThan(0.7);
  },
);

it.skipIf(!device)('stops a catamaran at the edge of a level without turning it over', async () => {
  const level = { world: WORLD, seaLevel: SEA_LEVEL, surface, exposure };
  const boundary = new Boundary(level);
  const limit = WORLD.width / 2;
  let [lean, furthest] = [0, 0];
  await sail(
    'catamaran',
    [
      { throttle: 1, rudder: 0, until: 4 },
      { throttle: 1, rudder: 0.4, until: 8 },
    ],
    {
      from: [limit - 90, AT_SEA[1] + 40],
      hasWaves: true,
      guide: ({ collider, max, mass, position }) => {
        const [halfLength, , halfWidth] = max;
        boundary.hold([{ pose: collider, halfLength, halfWidth, mass }]);
        lean = Math.max(lean, Math.abs(rotateVector(collider.rotation!, [0, 0, 1])[1]));
        furthest = Math.max(furthest, position[0]);
      },
    },
  );
  expect(furthest).toBeGreaterThan(limit - 22);
  expect(furthest).toBeLessThan(limit);
  expect(lean).toBeLessThan(0.45);
});

// Nothing holds the bow down or up but the water and where the weight is.
it.skipIf(!device).each(['frigate', 'hopper', 'catamaran'] as const)(
  'keeps the %s level at speed',
  async (name) => {
    const ship = await sail(name, [{ throttle: 1, rudder: 0, until: 7 }]);
    const nose = rotateVector(ship.collider.rotation!, [1, 0, 0])[1];
    expect(ship.speed).toBeGreaterThan(2);
    expect(Math.abs(nose)).toBeLessThan(0.08);
    expect(Math.abs(ship.heading)).toBeLessThan(0.1);
  },
);
