import { describe, expect, it } from 'vitest';
import type { Body } from '../../src/simulation/body';
import type { BoxCollider, Collider, TrackCollider } from '../../src/simulation/collider';
import type { GranularSimulation } from '../../src/simulation/granular-simulation';
import { ColliderLayout } from '../../src/simulation/layouts';
import { createSimulation, device, readBuffer, restart, run, syncColliders } from './harness';

const FRAME = 1 / 60;
const GRAVITY = 9.81;

/** A tracked carrier of about 9 tonnes, like the lower half of a digger. */
function createCarrier(position: Body['position']) {
  const body: Body = { position };
  const track = (z: number): TrackCollider => ({
    shape: 'track',
    body,
    position: [0, 0.4, z],
    size: [3.6, 0.8, 0.7],
    density: 1700,
    friction: 0.9,
    belt: 0,
  });
  const tracks = [track(-1), track(1)] as const;
  const top: BoxCollider = {
    shape: 'box',
    body,
    position: [0, 1, 0],
    size: [2, 0.8, 2],
    density: 600,
  };
  const mass = 2 * 1700 * 3.6 * 0.8 * 0.7 + 600 * 2 * 0.8 * 2;
  return { body, tracks, top, mass, colliders: [...tracks, top] as Collider[] };
}

/** Real sizes: cells of 20 cm. */
const createYard = (loose = true, firmness = 1) =>
  createSimulation({
    tank: { width: 12, height: 4, depth: 6 },
    cells: 36_000,
    materials: [{ base: 'dirt', cohesion: 4000, dampCohesion: 5000 }],
    fill: [{ height: 1.2 }],
    firmness,
    ...(loose ? {} : { focus: { depth: 0.01 } }),
  });

async function play(
  simulation: GranularSimulation,
  colliders: readonly Collider[],
  seconds: number,
  onFrame?: (time: number) => void,
) {
  for (let frame = 0; frame < seconds / FRAME; frame++) {
    onFrame?.(frame * FRAME);
    simulation.setColliders(colliders, FRAME);
    await run(simulation, FRAME);
    if (frame % 4 === 0) await syncColliders(simulation);
  }
  await syncColliders(simulation);
}

const lift = (colliders: readonly Collider[]) =>
  colliders.reduce((sum, { load }) => sum + (load?.force[1] ?? 0), 0);

describe.skipIf(!device)('bodies', () => {
  it.each([
    ['grains', true],
    ['solid ground', false],
  ] as const)('stand on %s, which carries their weight', async (_, loose) => {
    const simulation = createYard(loose);
    const { body, colliders, mass } = createCarrier([0, 1.25, 0]);
    await play(simulation, colliders, 2);
    simulation.destroy();
    expect(body.position[1]).toBeGreaterThan(0.8);
    expect(body.position[1]).toBeLessThan(1.25);
    expect(lift(colliders) / (mass * GRAVITY)).toBeCloseTo(1, 1);
  });

  it('sink in less where the ground is firmer', async () => {
    const depths: number[] = [];
    for (const firmness of [1, 4]) {
      const simulation = createYard(true, firmness);
      const { body, colliders } = createCarrier([0, 1.25, 0]);
      await play(simulation, colliders, 1.5);
      simulation.destroy();
      depths.push(1.2 - body.position[1]);
    }
    expect(depths[1]).toBeGreaterThan(0);
    expect(depths[1]! / depths[0]!).toBeLessThan(0.75);
  });

  it('drive on their tracks, and turn when those differ', async () => {
    const simulation = createYard();
    const { body, tracks, colliders } = createCarrier([-3, 1.25, 0]);
    await play(simulation, colliders, 0.5);
    for (const track of tracks) track.belt = 1;
    await play(simulation, colliders, 3);
    expect(body.position[0]).toBeGreaterThan(-1);
    expect(Math.abs(body.position[2])).toBeLessThan(0.3);
    // The left one is at negative z.
    tracks[0].belt = -1;
    await play(simulation, colliders, 2);
    simulation.destroy();
    expect(body.rotation![1]).toBeGreaterThan(0.2);
  });

  it('start again with their parts in place, not swept there through the ground', async () => {
    const simulation = createYard();
    const { body, colliders } = createCarrier([0, 1.25, 0]);
    const blade: BoxCollider = {
      shape: 'box',
      body,
      position: [3, -0.1, 0],
      size: [0.4, 0.8, 2.4],
      density: 600,
    };
    const all = [...colliders, blade];
    await play(simulation, all, 0.5);
    body.position = [0, 1.25, 0];
    blade.position = [3, 1.6, 0];
    restart(simulation, all);
    const { config, device: gpu } = simulation;
    await run(simulation, config.timeStep);
    const { size, offsets } = ColliderLayout;
    const start = (all.indexOf(blade) * size + offsets.center) / 4;
    const data = await readBuffer(gpu, simulation.colliders.buffer, size * all.length);
    simulation.destroy();
    const height = data[start + 1]! * config.cellSize + config.tankOrigin[1];
    expect(height).toBeCloseTo(1.25 + 1.6, 2);
  });

  it('push a tool that digs into the ground, where others stay on top', async () => {
    const depthOf = async (digs: number) => {
      const simulation = createYard();
      const body: Body = { position: [0, 1.25, 0] };
      const plate: BoxCollider = {
        shape: 'box',
        body,
        position: [0, 0.5, 0],
        size: [1, 1, 1.6],
        density: 1500,
        digs,
      };
      await play(simulation, [plate], 1.5);
      simulation.destroy();
      return 1.2 - body.position[1];
    };
    const [resting, digging] = [await depthOf(0), await depthOf(0.95)];
    expect(resting).toBeLessThan(0.35);
    expect(digging).toBeGreaterThan(resting + 0.2);
  });
});
