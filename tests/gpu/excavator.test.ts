import { describe, expect, it } from 'vitest';
import { Autopilot } from '../../demos/excavator/autopilot';
import { Excavator } from '../../demos/excavator/excavator';
import { Skip } from '../../demos/excavator/skip';
import { DIG_DEPTH, groundLevel, LAYERS, SKIP, SOILS, START } from '../../demos/excavator/terrain';
import { createSimulation, device, readParticles, run, syncColliders } from './harness';

const TANK = { width: 15, height: 6.5, depth: 15 };
const FRAME = 1 / 60;
/** kg/m³ of the clay and dirt that it digs up. */
const MEAN_DENSITY = 1600;

describe.skipIf(!device)('the excavator', () => {
  it('loads the skip with what it dug up', { timeout: 110_000 }, async () => {
    const names = Object.keys(SOILS);
    const simulation = createSimulation({
      tank: TANK,
      cells: (TANK.width * TANK.height * TANK.depth) / 0.16 ** 3,
      stepHeight: TANK.height,
      firmness: 3,
      maxFill: 0.5,
      materials: Object.values(SOILS),
      fill: LAYERS.map((fill) => ({ ...fill, index: names.indexOf(fill.material!) })),
      focus: { depth: DIG_DEPTH },
    });
    const skip = new Skip([SKIP[0], groundLevel(...SKIP) - 0.02, SKIP[1]], [3.4, 1, 2.1]);
    const excavator = new Excavator([START[0], groundLevel(...START), START[1]], [skip]);
    const autopilot = new Autopilot();
    const colliders = [...excavator.colliders, ...skip.colliders];
    autopilot.start();

    let carried = 0;
    for (let time = 0, turned = false; time < 27; time += FRAME) {
      excavator.update(autopilot.read(excavator, FRAME), FRAME);
      skip.update(FRAME);
      if (autopilot.step === 8) turned = true;
      if (autopilot.step === 7) carried = excavator.payload;
      if (turned && autopilot.step === 1) break;
      simulation.setColliders(colliders, FRAME);
      await run(simulation, FRAME);
      await syncColliders(simulation, 0);
    }
    const { positions } = await readParticles(simulation);
    const inside = positions.filter(([x, y, z]) => {
      // Without the walls, where nothing should be, and with the heap on top.
      const { min, max } = skip;
      return (
        Math.abs(x - (min[0] + max[0]) / 2) < 1.7 &&
        Math.abs(z - (min[2] + max[2]) / 2) < 1.05 &&
        y > min[1] + 0.1 &&
        y < max[1] + 0.4
      );
    }).length;
    const counted = inside * simulation.config.particleSpacing ** 3 * MEAN_DENSITY;
    simulation.destroy();
    expect(carried).toBeGreaterThan(1000);
    expect(counted / carried).toBeGreaterThan(0.6);
    expect(skip.weight / counted).toBeGreaterThan(0.7);
    expect(skip.weight / counted).toBeLessThan(1.3);
  });
});
