import { expect, it } from 'vitest';
import { groundLevel, WATER_LEVEL } from '../../demos/lake/landscape';
import { createScene } from '../../demos/lake/scene';
import { LEVERS_AT_REST } from '../../demos/excavator/excavator';
import { Parking } from '../../demos/testzone/parking';
import { createTank } from './coupled-harness';
import { device } from './harness';

const CELL = 0.32;

it.skipIf(!device)('keeps boats afloat, and lets a machine leave tracks in the soil', async () => {
  const { water, solids, isTaken, land, boats, hulks } = createScene('low', CELL);
  const tank = await createTank(water, solids, isTaken);
  const { loader } = land;
  const parking = new Parking(land);
  const [startX, , startZ] = loader.body.position;
  let before = 0;
  const play = async (until: number, drive: number) => {
    while (tank.water.time < until) {
      const elapsed = tank.water.time - before;
      before = tank.water.time;
      land.update('loader', { ...LEVERS_AT_REST, drive }, elapsed);
      parking.update([loader.body], elapsed);
      for (const boat of Object.values(boats)) boat.update({ throttle: 0, rudder: 0 }, 0, elapsed);
      hulks.update();
      await tank.run(1 / 60);
    }
  };
  await play(1.5, 0);
  await play(4, 0.8);
  const grains = await tank.grainPositions();
  tank.destroy();

  expect(loader.body.position[0] - startX).toBeGreaterThan(3);
  expect(land.roller.body.parked).toBe(true);
  for (const { collider } of [boats.dinghy, boats.workboat]) {
    expect(collider.position[1]).toBeGreaterThan(WATER_LEVEL - 0.3);
  }
  // Deeper below the wheels than between them.
  const depthAt = (side: number) => {
    let top = 0;
    for (const [x, y, z] of grains) {
      if (Math.abs(x - startX - 1) < 0.8 && Math.abs(z - startZ - side) < 0.2)
        top = Math.max(top, y);
    }
    return groundLevel(startX + 1, startZ) - top;
  };
  expect(Math.max(depthAt(1), depthAt(-1))).toBeGreaterThan(depthAt(0) + 0.02);
});
