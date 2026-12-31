import { describe, expect, it } from 'vitest';
import type { Body, MaterialOptions } from '../../src';
import { Truck } from '../../demos/vehicles/truck';
import { SOILS } from '../../demos/excavator/terrain';
import { Buggy, DUNE_BUGGY } from '../../demos/vehicles/buggy';
import { RACING_BUGGY } from '../../demos/vehicles/racing-buggy';
import { Bulldozer } from '../../demos/vehicles/bulldozer';
import { Loader } from '../../demos/vehicles/loader';
import { Roller } from '../../demos/vehicles/roller';
import { HANDS_OFF } from '../../demos/vehicles/rover';
import type { Ground, TerrainFill } from '../../src/simulation/seeding';
import { rotateVector } from '../../src/math/quaternion';
import type { Collider } from '../../src/simulation/collider';
import { createSimulation, device, readParticles, run, syncColliders } from './harness';

/** As strong as they are at full size. */
const GROUNDS: Readonly<Record<string, MaterialOptions>> = {
  topsoil: {
    ...SOILS.topsoil!,
    cohesion: 3000,
    dampCohesion: 3000,
    brittleness: 14,
    healing: 0.2,
  },
  sand: { ...SOILS.sand!, dampCohesion: 700 },
  clay: { ...SOILS.subsoil!, cohesion: 4500, dampCohesion: 4500 },
  mud: SOILS.mud!,
  gravel: SOILS.gravel!,
  packed: {
    base: 'dirt',
    friction: 45,
    cohesion: 60_000,
    dampCohesion: 60_000,
    brittleness: 0,
    grainSize: 0.03,
  },
};

const GROUND = 3.45;
const FRAME = 1 / 60;
const CELL = 0.25;
const START = [-6, GROUND, 0] as const;

function createField(
  soil: string,
  heap?: TerrainFill,
  ground?: Ground,
  tank = { width: 20, height: 7.5, depth: 7 },
  maxFill = 0.4,
) {
  return createSimulation({
    tank,
    cells: (tank.width * tank.height * tank.depth) / CELL ** 3,
    stepHeight: 3.7,
    firmness: 3,
    maxFill,
    materials: [GROUNDS[soil]!],
    // A pad to drive fast on is only firm ground.
    fill: [...(tank.width > 20 ? [] : [{ height: GROUND }]), ...(heap ? [heap] : [])],
    ...(ground ? { ground } : { focus: { depth: 1.3 } }),
    sleepSpeed: 0.1,
  });
}

async function play(
  simulation: ReturnType<typeof createField>,
  machine: { readonly colliders: readonly Collider[] },
  seconds: number,
  update: () => void,
): Promise<void> {
  for (let time = 0; time < seconds; time += FRAME) {
    update();
    simulation.setColliders(machine.colliders, FRAME);
    await run(simulation, FRAME);
    await syncColliders(simulation, 0);
  }
}

const MACHINES = {
  truck: () => new Truck(START),
  bulldozer: () => new Bulldozer(START),
  loader: () => new Loader(START),
  roller: () => new Roller(START),
  buggy: () => new Buggy(START),
  racer: () => new Buggy(START, RACING_BUGGY),
};

/** How deep a machine stands and where it got to, after most of the throttle for a while. */
async function drive(name: keyof typeof MACHINES, soil: string) {
  const simulation = createField(soil);
  const machine = MACHINES[name]();
  const go = (seconds: number, throttle: number) =>
    play(simulation, machine, seconds, () => {
      if (machine instanceof Truck) machine.update({ drive: throttle, steer: 0, tip: 0 }, FRAME);
      else machine.update({ ...HANDS_OFF, drive: throttle }, FRAME);
    });
  await go(1.5, 0);
  await go(2, 0.75);
  simulation.destroy();
  const [x, y] = machine.body.position;
  const nose = rotateVector(machine.body.rotation!, [1, 0, 0])[1];
  return { depth: GROUND - y, way: x - START[0], nose };
}

describe.skipIf(!device)('machines on soil', () => {
  it.each(['truck', 'bulldozer', 'loader', 'roller', 'buggy', 'racer'] as const)(
    'let the %s drive on sand, a few centimetres deep',
    async (name) => {
      const { depth, way, nose } = await drive(name, 'sand');
      expect(depth).toBeGreaterThan(0.01);
      expect(depth).toBeLessThan(0.13);
      expect(way).toBeGreaterThan(1.2);
      // The racing buggy squats as it pulls away.
      expect(Math.abs(nose)).toBeLessThan(0.08);
    },
  );

  it('tilt in the air against the wheels that the throttle turns', async () => {
    const noseAfterFall = async (throttle: number) => {
      const simulation = createField('sand');
      const racer = new Buggy([START[0], GROUND + 1.3, START[2]], RACING_BUGGY);
      await play(simulation, racer, 0.4, () =>
        racer.update({ ...HANDS_OFF, drive: throttle }, FRAME),
      );
      simulation.destroy();
      return rotateVector(racer.body.rotation!, [1, 0, 0])[1];
    };
    expect(await noseAfterFall(1)).toBeGreaterThan((await noseAfterFall(0)) + 0.03);
  });

  it('steer by their front wheels, even while all of them spin', async () => {
    const simulation = createField('sand');
    const buggy = new Buggy(START);
    const go = (seconds: number, steer: number) =>
      play(simulation, buggy, seconds, () =>
        buggy.update({ ...HANDS_OFF, drive: 1, steer }, FRAME),
      );
    await go(0.7, 0);
    expect(Math.abs(buggy.heading)).toBeLessThan(0.03);
    await go(0.9, 1);
    simulation.destroy();
    expect(buggy.heading).toBeGreaterThan(0.15);
    expect(rotateVector(buggy.rotation, [0, 1, 0])[1]).toBeGreaterThan(0.98);
  });

  it.each([
    ['buggy', 2.3],
    ['truck', 3.6],
    ['loader', 3.8],
  ] as const)(
    'let the %s roll over the edge of a road that it stands a little below',
    async (name, seconds) => {
      const isRoad = (x: number) => x > -1;
      const simulation = createField('sand', undefined, (x) => ({
        height: GROUND - (isRoad(x) ? 0 : 1.3),
        material: 0,
      }));
      const machine = MACHINES[name]();
      let steepest = 0;
      let highest = 0;
      await play(simulation, machine, seconds, () => {
        if (machine instanceof Truck) machine.update({ drive: 1, steer: 0, tip: 0 }, FRAME);
        else machine.update({ ...HANDS_OFF, drive: 1 }, FRAME);
        const { position, rotation = [0, 0, 0, 1] } = machine.body;
        const nose = rotateVector(rotation, [1, 0, 0])[1];
        steepest = Math.max(steepest, Math.abs(nose));
        highest = Math.max(highest, position[1] - GROUND);
      });
      simulation.destroy();
      // With all of its axles.
      expect(machine.body.position[0]).toBeGreaterThan(2);
      expect(steepest).toBeLessThan(0.12);
      expect(highest).toBeLessThan(0.15);
    },
  );

  it('come to rest at the height they were made for, land on their springs and stay upright', async () => {
    const simulation = createField('sand', undefined, () => ({ height: GROUND, material: 0 }));
    const buggy = new Buggy([START[0], GROUND + 0.8, 0]);
    let lowest = Infinity;
    await play(simulation, buggy, 2.5, () => {
      buggy.update(HANDS_OFF, FRAME);
      lowest = Math.min(lowest, buggy.body.position[1]);
    });
    simulation.destroy();
    // The springs give way before the wheels are back where they belong.
    expect(lowest).toBeLessThan(GROUND - 0.05);
    expect(lowest).toBeGreaterThan(GROUND - 0.25);
    expect(Math.abs(buggy.body.position[1] - GROUND)).toBeLessThan(0.01);
    expect(rotateVector(buggy.rotation, [0, 1, 0])[1]).toBeGreaterThan(0.999);
  });

  it('dive when they brake, and stop as fast as the grip of the tyres allows', async () => {
    const simulation = createField('sand', undefined, () => ({ height: GROUND, material: 0 }));
    const buggy = new Buggy([-8, GROUND, 0]);
    await play(simulation, buggy, 1.6, () => buggy.update({ ...HANDS_OFF, drive: 1 }, FRAME));
    // Over the ground, as the wheels still spin a little faster than that.
    const speed = buggy.body.motion!.velocity[0];
    const [start] = buggy.body.position;
    let nose = 0;
    let time = 0;
    await play(simulation, buggy, 1.5, () => {
      const isMoving = buggy.speed > 0.4;
      if (isMoving) time += FRAME;
      buggy.update({ ...HANDS_OFF, drive: isMoving ? -1 : 0 }, FRAME);
      nose = Math.min(nose, rotateVector(buggy.rotation, [1, 0, 0])[1]);
    });
    simulation.destroy();
    expect(speed).toBeGreaterThan(5);
    expect(nose).toBeLessThan(-0.015);
    expect(nose).toBeGreaterThan(-0.12);
    // Tyres with a grip of 1.6 are good for 16 m/s², and the sand adds a little.
    expect(buggy.body.position[0] - start).toBeGreaterThan(speed ** 2 / 2 / 19);
    expect(time).toBeLessThan(1.2);
  });

  it.each(['buggy', 'truck', 'loader'] as const)(
    'hold the %s on a slope while nobody drives',
    async (name) => {
      const heightAt = (x: number) => GROUND + 0.12 * (x - START[0]);
      const simulation = createField('sand', undefined, (x) => ({
        height: heightAt(x),
        material: 0,
      }));
      const machine = MACHINES[name]();
      const rest = (seconds: number) =>
        play(simulation, machine, seconds, () => {
          if (machine instanceof Truck) machine.update({ drive: 0, steer: 0, tip: 0 }, FRAME);
          else machine.update(HANDS_OFF, FRAME);
        });
      await rest(1.2);
      const [before] = machine.body.position;
      await rest(1.2);
      simulation.destroy();
      expect(Math.abs(machine.body.position[0] - before)).toBeLessThan(0.03);
    },
  );

  it.each(['buggy', 'truck', 'loader'] as const)(
    'let the %s start with its wheels turned all the way',
    async (name) => {
      const simulation = createField('sand', undefined, () => ({ height: GROUND, material: 0 }));
      const machine = MACHINES[name]();
      const go = (seconds: number, drive: number) =>
        play(simulation, machine, seconds, () => {
          if (machine instanceof Truck) machine.update({ drive, steer: 1, tip: 0 }, FRAME);
          else machine.update({ ...HANDS_OFF, drive, steer: 1 }, FRAME);
        });
      await go(1, 0);
      await go(1.6, 0.6);
      simulation.destroy();
      expect(machine.heading).toBeGreaterThan(0.15);
    },
  );

  it('steer at speed as far as the tyres hold, without spinning around', async () => {
    const pad = { width: 72, height: 7.5, depth: 50 };
    const simulation = createField(
      'sand',
      undefined,
      () => ({ height: 3, material: 0 }),
      pad,
      0.02,
    );
    const buggy = new Buggy([-32, 3, 15]);
    const go = (seconds: number, drive: number, steer: number) =>
      play(simulation, buggy, seconds, () => buggy.update({ ...HANDS_OFF, drive, steer }, FRAME));
    await go(1.8, 1, 0);
    expect(buggy.speed).toBeGreaterThan(10);
    await go(0.5, 0, 1);
    const [left] = buggy.colliders;
    expect('steering' in left! && left.steering![1]).toBeGreaterThan(0.1);
    await go(0.8, 0, 1);
    simulation.destroy();
    expect(buggy.heading).toBeGreaterThan(0.6);
    expect(buggy.heading).toBeLessThan(1.8);
    expect(rotateVector(buggy.rotation, [0, 1, 0])[1]).toBeGreaterThan(0.98);
  });

  it.each([
    ['dune', DUNE_BUGGY],
    ['racing', RACING_BUGGY],
  ] as const)('let a %s buggy go straight on after a flick at full speed', async (_, type) => {
    const pad = { width: 190, height: 6, depth: 30 };
    const bumps = (x: number, z: number) => 0.04 * Math.sin(x * 0.9) * Math.cos(z * 0.7);
    const simulation = createField(
      'topsoil',
      undefined,
      (x, z) => ({ height: 2.5 + bumps(x, z), material: 0 }),
      pad,
      0.01,
    );
    const buggy = new Buggy([-90, 2.55, 0], type);
    const motions: Body['motion'][] = [];
    const go = (seconds: number, steer: number) =>
      play(simulation, buggy, seconds, () => {
        // On a page, the driver feels everything a few frames late.
        const { motion } = buggy.body;
        motions.push(motion);
        const late = motions.at(-3);
        if (late) buggy.body.motion = late;
        buggy.update({ ...HANDS_OFF, drive: 1, steer }, FRAME);
        buggy.body.motion = motion;
      });
    await go(3, 0);
    expect(buggy.speed).toBeGreaterThan(18);
    await go(0.2, 1);
    await go(0.7, 0);
    motions.length = 0;
    await go(0.8, 0);
    simulation.destroy();
    const swing = Math.max(...motions.map((motion) => Math.abs(motion!.spin[1])));
    expect(swing).toBeLessThan(0.35);
  });

  it('let a racing buggy hold a long bend at full throttle', async () => {
    const pad = { width: 120, height: 7.5, depth: 80 };
    const simulation = createField(
      'topsoil',
      undefined,
      () => ({ height: 3, material: 0 }),
      pad,
      0.01,
    );
    const racer = new Buggy([-55, 3, 30], RACING_BUGGY);
    const go = (seconds: number, steer: number) =>
      play(simulation, racer, seconds, () =>
        racer.update({ ...HANDS_OFF, drive: 1, steer }, FRAME),
      );
    await go(2, 0);
    expect(racer.speed).toBeGreaterThan(18);
    await go(1.2, 1);
    const early = racer.heading;
    await go(1.2, 1);
    simulation.destroy();
    // It goes on turning for as long as the driver wants to, and the tail does not come around.
    expect(early).toBeGreaterThan(0.4);
    expect(racer.heading - early).toBeGreaterThan(0.3);
    expect(racer.heading).toBeLessThan(3);
    expect(rotateVector(racer.rotation, [0, 1, 0])[1]).toBeGreaterThan(0.95);
  });

  it.each([
    ['dune', DUNE_BUGGY],
    ['racing', RACING_BUGGY],
  ] as const)('let a %s buggy get faster in a tight bend on deep sand', async (_, type) => {
    const tank = { width: 46, height: 6, depth: 28 };
    const simulation = createSimulation({
      tank,
      cells: (tank.width * tank.height * tank.depth) / CELL ** 3,
      stepHeight: 3.7,
      firmness: 3,
      maxFill: 0.2,
      materials: [GROUNDS.sand!],
      fill: [{ height: 2.5 }],
      ground: () => ({ height: 1.6, material: 0 }),
      sleepSpeed: 0.1,
    });
    const buggy = new Buggy([-20, 2.5, 10], type);
    const go = async (seconds: number, steer: number) => {
      await play(simulation, buggy, seconds, () =>
        buggy.update({ ...HANDS_OFF, drive: 1, steer }, FRAME),
      );
      const [x, , z] = buggy.body.motion!.velocity;
      return Math.hypot(x, z);
    };
    await go(0.9, 0);
    const early = await go(0.6, 1);
    const late = await go(1.2, 1);
    simulation.destroy();
    expect(late).toBeGreaterThan(early + 2);
    expect(buggy.heading).toBeGreaterThan(0.5);
    expect(rotateVector(buggy.rotation, [0, 1, 0])[1]).toBeGreaterThan(0.95);
  });

  it.each(['sand', 'mud'])('pull better on %s with lugs than on smooth tyres', async (soil) => {
    const pull = async (isSmooth: boolean) => {
      const simulation = createField(soil);
      const buggy = new Buggy(START);
      if (isSmooth) for (const part of buggy.colliders) Object.assign(part, { lugs: undefined });
      const go = (seconds: number, drive: number) =>
        play(simulation, buggy, seconds, () => buggy.update({ ...HANDS_OFF, drive }, FRAME));
      await go(1, 0);
      await go(1.4, 1);
      simulation.destroy();
      return buggy.body.position[0] - START[0];
    };
    const [lugs, smooth] = [await pull(false), await pull(true)];
    expect(lugs).toBeGreaterThan(1.04 * smooth);
  });

  it('carry tracks over mud in which narrow wheels get stuck', async () => {
    const tracked = await drive('bulldozer', 'mud');
    const wheeled = await drive('loader', 'mud');
    expect(tracked.way).toBeGreaterThan(1);
    expect(wheeled.way).toBeLessThan(0.3);
    expect(wheeled.depth).toBeGreaterThan(tracked.depth);
  });

  it('let a loader fill its bucket from a heap', async () => {
    const heap: TerrainFill = {
      base: () => GROUND + 0.002,
      height: (x, z) => GROUND + 2 * (1 - Math.hypot(x - 1, z) / 3.2),
    };
    const simulation = createField('sand', heap);
    const loader = new Loader(START);
    const work = (seconds: number, pedals: Partial<typeof HANDS_OFF>) =>
      play(simulation, loader, seconds, () => loader.update({ ...HANDS_OFF, ...pedals }, FRAME));
    await work(1, { tilt: 1, lift: -0.8 });
    await work(2.2, { drive: 0.6 });
    await work(1.6, { drive: 0.35, tilt: -1, lift: 0.3 });
    await work(1.6, { lift: 1, tilt: -0.3 });
    await work(2, { drive: -0.6 });
    const { positions } = await readParticles(simulation);
    simulation.destroy();
    const [x] = loader.body.position;
    const held = positions.filter(([px, y]) => y > GROUND + 1 && Math.abs(px - x) < 5).length;
    // In m³. Its bucket holds about three.
    expect(held * simulation.config.particleSpacing ** 3).toBeGreaterThan(1);
  });

  it('let a bulldozer push a pile ahead without burying itself', async () => {
    const simulation = createField('topsoil');
    const bulldozer = new Bulldozer(START);
    const work = (seconds: number, pedals: Partial<typeof HANDS_OFF>) =>
      play(simulation, bulldozer, seconds, () =>
        bulldozer.update({ ...HANDS_OFF, ...pedals }, FRAME),
      );
    await work(1.3, { lift: -1 });
    await work(4.5, { drive: 0.7 });
    const { positions } = await readParticles(simulation);
    simulation.destroy();
    const [x, y] = bulldozer.body.position;
    const pile = positions.filter(
      ([px, py, pz]) => px > x + 3 && px < x + 6 && Math.abs(pz) < 2.4 && py > GROUND + 0.05,
    ).length;
    expect(pile * simulation.config.particleSpacing ** 3).toBeGreaterThan(0.8);
    expect(x - START[0]).toBeGreaterThan(3.5);
    expect(GROUND - y).toBeLessThan(0.45);
  });
});
