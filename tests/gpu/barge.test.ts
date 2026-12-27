import { expect, it } from 'vitest';
import { Barge } from '../../demos/coast/barge';
import { bedrock, BERTH, coastline, exposure, MAP } from '../../demos/island/island';
import { rotateVector } from '../../src/math/quaternion';
import { createTank } from './coupled-harness';
import { device } from './harness';

const LEVEL = 1.7;
const CELL = 0.235;

// Out of the harbour of the island at full speed, first straight and then with a turn.
it.skipIf(!device)('keeps the hold of a barge dry at sea', { timeout: 150_000 }, async () => {
  const barge = new Barge({
    berth: BERTH,
    seaLevel: LEVEL,
    ground: coastline,
    thrust: 34_000,
    topSpeed: 3.2,
  });
  const window = { width: 28, depth: 20 };
  const tank = await createTank(
    {
      tank: { width: 68, height: 7.5, depth: 60 },
      endless: true,
      seabed: { ...MAP, height: coastline, exposure },
      detailArea: { ...window, center: BERTH },
      fill: LEVEL / 7.5,
      particles: (window.width * window.depth * LEVEL * 4) / CELL ** 3,
      colliders: [barge.collider],
      swell: [
        { height: 0.21, length: 15, direction: [0.35, 1] },
        { height: 0.12, length: 9.4, direction: [-0.3, 1] },
      ],
      performance: { maxWaterDepth: 2.6 },
    },
    {
      world: { width: 480, depth: 440 },
      ground: (x, z) => ({ height: bedrock(x, z) }),
      fill: [{ height: 0.3, area: { min: [90, 40], max: [92, 42] } }],
      maxFill: 0.05,
      performance: { stepHeight: 'tank' },
    },
  );
  const course = [
    [-14, -66],
    [-20, -200],
  ] as const;
  let before = 0;
  while (tank.water.time < 20) {
    const [x, , z] = barge.collider.position;
    tank.water.detailCenter = [x, z];
    const [goalX, goalZ] = course[z > -60 ? 0 : 1];
    const off = Math.atan2(z - goalZ, goalX - x) - barge.heading;
    const turn = Math.atan2(Math.sin(off), Math.cos(off));
    const { time } = tank.water;
    const isSailing = time > 1;
    barge.update(
      {
        throttle: isSailing && Math.abs(turn) < 1 ? 1 : 0,
        rudder: isSailing && Math.abs(turn) > 0.1 ? Math.sign(turn) : 0,
      },
      0,
      time - before,
    );
    before = time;
    await tank.run(1 / 60);
  }
  const { position, rotation } = barge.collider;
  const [qx, qy, qz, qw] = rotation!;
  const inside = (await tank.waterWorldPositions()).filter(([x, y, z]) => {
    const [ahead, up, aside] = rotateVector(
      [-qx, -qy, -qz, qw],
      [x - position[0], y - position[1], z - position[2]],
    );
    return Math.abs(ahead) < 3.6 && Math.abs(aside) < 1.2 && up > -0.37 && up < 0.7;
  });
  tank.destroy();
  expect(position[2]).toBeLessThan(BERTH[1] - 25);
  expect(position[1]).toBeGreaterThan(LEVEL - 0.3);
  // In m³, of the 12 that would fit.
  expect((inside.length * CELL ** 3) / 4).toBeLessThan(0.05);
});
