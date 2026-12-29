import { describe, expect, it } from 'vitest';
import { Autopilot } from '../../demos/excavator/autopilot';
import { Excavator, LEVERS_AT_REST } from '../../demos/excavator/excavator';
import type { Joints } from '../../demos/excavator/geometry';
import { Skip } from '../../demos/excavator/skip';
import { DIG_DEPTH, groundLevel, LAYERS, SKIP, SOILS, START } from '../../demos/excavator/terrain';
import {
  DEPTH,
  exposure,
  onSurface,
  PLACES,
  SEA_LEVEL,
  surface,
  terrainAt,
  WORLD,
  ZONE_SOILS,
} from '../../demos/testzone/zone';
import { createTank } from './coupled-harness';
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

  it('fills its bucket on land that can be dug everywhere', { timeout: 60_000 }, async () => {
    const [place] = PLACES.dirt;
    const excavator = new Excavator(onSurface(place));
    const window = { width: 20, depth: 16 };
    const cell = 0.25;
    const tank = await createTank(
      {
        tank: { width: 80, height: 7.5, depth: 70 },
        endless: true,
        seabed: { ...WORLD, height: surface, exposure },
        detailArea: { ...window, center: place },
        fill: SEA_LEVEL / 7.5,
        particles: (window.width * window.depth * SEA_LEVEL * 4) / cell ** 3,
        performance: { maxWaterDepth: 2.6 },
      },
      {
        world: WORLD,
        materials: ZONE_SOILS,
        material: 'topsoil',
        terrain: { at: terrainAt, seaLevel: SEA_LEVEL, depth: DEPTH, give: 0.12 },
        colliders: [...excavator.colliders],
        performance: { stepHeight: 'tank' },
      },
    );
    tank.layer.focus = place;
    const scoop: readonly (Partial<Joints> & { until: number })[] = [
      { boom: 0.55, stick: -0.8, bucket: -0.5, until: 2.6 },
      { boom: -0.15, stick: -1.05, bucket: -0.7, until: 4.8 },
      { boom: -0.12, stick: -1.9, bucket: -1.2, until: 7 },
      { boom: 0.05, stick: -2.1, bucket: -2.3, until: 8.6 },
      { boom: 0.75, bucket: -2.5, until: 11.6 },
    ];
    let before = 0;
    for (const { until, ...pose } of scoop) {
      while (tank.water.time < until) {
        const { time } = tank.water;
        const levers = { ...LEVERS_AT_REST };
        for (const joint of ['boom', 'stick', 'bucket'] as const) {
          const missing = (pose[joint] ?? excavator.joints[joint]) - excavator.joints[joint];
          levers[joint] = Math.min(Math.max(missing / 0.12, -1), 1);
        }
        excavator.update(levers, time - before);
        before = time;
        await tank.run(FRAME);
      }
    }
    tank.destroy();
    // Without teeth that go in, it scrapes together less than half a tonne.
    expect(excavator.payload).toBeGreaterThan(1500);
  });
});
