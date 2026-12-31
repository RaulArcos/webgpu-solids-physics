import { expect, it } from 'vitest';
import type { Place } from '../../demos/shared/shapes';
import { OFFROAD } from '../../demos/offroad/course';
import { createTank } from './coupled-harness';
import { device } from './harness';

const CELL = 0.27;
const SPEED = 14;
/** These many may fly up on their own. */
const DROPS = 20;
/** Along the bank of the inlet and back. */
const WAY: readonly Place[] = [
  [-36, -39],
  [-78, -52],
  [-48, -42],
  [-22, -34],
];

it.skipIf(!device)(
  'keeps the water of the inlet calm while a buggy races past it',
  async () => {
    const { world, height, seaLevel, surface, exposure, soils, terrainAt, depth } = OFFROAD;
    const window = { width: 32, depth: 24 };
    let [x, z] = WAY[0]!;
    const tank = await createTank(
      {
        tank: { width: 130, height, depth: 110 },
        endless: true,
        seabed: { ...world, height: surface, exposure },
        detailArea: { ...window, center: [x, z] },
        fill: seaLevel / height,
        particles: (window.width * window.depth * seaLevel * 4) / CELL ** 3,
        performance: { preset: 'speed', maxWaterDepth: 3.2 },
      },
      {
        world,
        materials: soils,
        material: 'topsoil',
        terrain: { at: terrainAt, seaLevel, depth, reach: 8 },
        performance: { preset: 'fast', stepHeight: 'tank' },
      },
    );
    let highest = 0;
    for (const [toX, toZ] of WAY.slice(1)) {
      const steps = Math.ceil((Math.hypot(toX - x, toZ - z) / SPEED) * 60);
      const [fromX, fromZ] = [x, z];
      for (let i = 1; i <= steps; i++) {
        [x, z] = [fromX + ((toX - fromX) * i) / steps, fromZ + ((toZ - fromZ) * i) / steps];
        tank.water.detailCenter = tank.layer.focus = [x, z];
        await tank.run(1 / 60);
        if (i % 20 > 0) continue;
        const heights = (await tank.waterPositions()).map(([, y]) => y).sort((a, b) => b - a);
        highest = Math.max(highest, heights[DROPS]!);
      }
    }
    tank.destroy();
    expect(highest).toBeGreaterThan(seaLevel - 0.4);
    expect(highest).toBeLessThan(seaLevel + 0.15);
  },
  60_000,
);
