import { describe, expect, it } from 'vitest';
import { SolidsError } from '../../src/errors';
import { resolvePerformance, ResolutionGovernor } from '../../src/performance';
import { chooseCellCount, Pile } from '../../src/pile';
import {
  completeConfig,
  createSimulationConfig,
  type SimulationOptions,
} from '../../src/simulation/config';
import { MATERIALS, resolveMaterial } from '../../src/simulation/material';
import {
  groundBelow,
  isFilled,
  measureLayers,
  seedLayers,
  toLayer,
  type Fill,
} from '../../src/simulation/seeding';

const tank = { width: 2, height: 1, depth: 1 };
const options: SimulationOptions = {
  tank,
  cells: 90_000,
  gravity: [0, -9.81, 0],
  maxFill: 0.5,
};
const layers = (...fills: Fill[]) => fills.map((fill, i) => toLayer(fill, i, tank));

describe('createSimulationConfig', () => {
  it('makes the cells larger when the GPU could not handle the grid', () => {
    const tank = { width: 64, height: 7.5, depth: 64 };
    const { gridSize, cellSize } = createSimulationConfig({ ...options, tank, cells: 5_000_000 });
    const blocks = gridSize.reduce((product, cells) => product * Math.ceil(cells / 4), 1);
    expect(blocks).toBeLessThanOrEqual(65_535);
    // Not by more than needed.
    expect(blocks).toBeGreaterThan(60_000);
    expect(gridSize[0] * cellSize).toBeCloseTo(64, 0);
  });

  it('takes longer steps with a higher margin or a lower pile', () => {
    const { timeStep } = createSimulationConfig(options);
    expect(
      createSimulationConfig({ ...options, stepMargin: 0.65 }).timeStep / timeStep,
    ).toBeCloseTo(1.3, 1);
    expect(createSimulationConfig({ ...options, stepHeight: 0.4 }).timeStep).toBeGreaterThan(
      timeStep * 1.3,
    );
  });

  it('accepts the grid of another engine as it is', () => {
    const own = createSimulationConfig(options);
    const { gridSize, cellSize, timeStep } = completeConfig(own, 0.5, 0.5);
    expect({ gridSize, cellSize, timeStep }).toEqual({
      gridSize: own.gridSize,
      cellSize: own.cellSize,
      timeStep: own.timeStep,
    });
  });

  it.each([
    ['tank size', { tank: { width: 0, height: 1, depth: 1 } }],
    ['fill limit', { maxFill: 1.5 }],
    ['cell count', { cells: 0 }],
    ['step margin', { stepMargin: 2 }],
  ])('rejects an invalid %s', (_, override) => {
    expect(() => createSimulationConfig({ ...options, ...override })).toThrow(SolidsError);
  });
});

describe('resolveMaterial', () => {
  it('changes only what is given', () => {
    const custom = resolveMaterial({ base: 'dirt', friction: 20 });
    expect(custom.friction).toBe(20);
    expect(custom.density).toBe(MATERIALS.dirt.density);
  });

  it.each([{ density: -1 }, { friction: 95 }, { cohesion: Number.NaN }])('rejects %o', (bad) => {
    expect(() => resolveMaterial(bad)).toThrow(SolidsError);
  });

  it('rejects unknown names', () => {
    expect(() => resolveMaterial('cheese' as 'sand')).toThrow(SolidsError);
  });
});

describe('layers', () => {
  it('measures boxes and landscapes', () => {
    const { volume, height } = measureLayers(
      layers({ min: [-1, 0, -0.5], max: [0, 0.4, 0.5] }, { height: (x) => Math.max(x, 0) * 0.5 }),
    );
    expect(volume).toBeCloseTo(0.4 + 0.25, 2);
    expect(height).toBeCloseTo(0.5, 1);
  });

  it('knows which places are taken', () => {
    const terrain = layers({ height: (x) => 0.2 + 0.1 * x, base: 0.05 });
    expect(isFilled(terrain, 0, 0.15, 0)).toBe(true);
    expect(isFilled(terrain, 0, 0.25, 0)).toBe(false);
    expect(isFilled(terrain, 0, 0.02, 0)).toBe(false);
  });

  it('seeds the right amount of material', () => {
    const spacing = 0.02;
    const { count, positions } = seedLayers(layers({ height: 0.3 }), spacing, () => 0.5);
    expect((count * spacing ** 3) / 0.6).toBeCloseTo(1, 1);
    expect(Math.max(...positions.filter((_, i) => i % 3 === 1))).toBeLessThan(0.3);
  });

  it('leaves out what is solid ground', () => {
    const terrain = layers({ height: 0.4 });
    const ground = groundBelow(terrain, { depth: 0.1 });
    expect(ground(0, 0).height).toBeCloseTo(0.3);
    const all = seedLayers(terrain, 0.02, () => 0.5).count;
    expect(seedLayers(terrain, 0.02, () => 0.5, ground).count / all).toBeCloseTo(0.25, 2);
  });

  it('has no loose material outside the radius of the focus', () => {
    const ground = groundBelow(layers({ height: 0.4 }), { depth: 0.1, radius: 0.3 });
    expect(ground(0, 0).height).toBeCloseTo(0.3);
    expect(ground(0.5, 0).height).toBeCloseTo(0.4);
  });

  it('draws the ground with the layer it is in', () => {
    const ground = groundBelow(layers({ height: 0.2 }, { height: 0.5, base: 0.2 }), { depth: 0.1 });
    expect(ground(0, 0).material).toBe(1);
    const deeper = groundBelow(layers({ height: 0.2 }, { height: 0.5, base: 0.2 }), {
      depth: 0.35,
    });
    expect(deeper(0, 0).material).toBe(0);
  });
});

describe('Pile', () => {
  const performance = resolvePerformance();

  it('turns a number of particles into a grid that gives about that many', () => {
    const pile = new Pile({ fill: 0.5 }, tank, performance);
    expect(chooseCellCount({ particles: 100_000 }, pile)).toBeCloseTo(50_000, -3);
  });

  it('rejects materials nobody defined', () => {
    expect(() => new Pile({ material: 'cheese' }, tank, performance)).toThrow(SolidsError);
  });
});

describe('resolvePerformance', () => {
  it('lets every option override the preset', () => {
    const resolved = resolvePerformance({ preset: 'fast', halfSurface: false, sleep: undefined });
    expect(resolved.halfSurface).toBe(false);
    expect(resolved.sleep).toBe(true);
    expect(resolved.stepMargin).toBe(resolvePerformance('fast').stepMargin);
  });

  it('can turn off automatic resolution', () => {
    expect(resolvePerformance('fast').autoResolution).not.toBeNull();
    expect(resolvePerformance({ preset: 'fast', autoResolution: false }).autoResolution).toBeNull();
    expect(resolvePerformance({ autoResolution: { targetFps: 30 } }).autoResolution).toEqual({
      targetFps: 30,
      minScale: 0.5,
    });
  });

  it('rejects unknown presets', () => {
    expect(() => resolvePerformance('turbo' as 'fast')).toThrow(SolidsError);
  });
});

describe('ResolutionGovernor', () => {
  const play = (governor: ResolutionGovernor, fps: number, seconds: number) => {
    for (let i = 0; i < fps * seconds; i++) governor.update(1 / fps);
  };

  it('goes down to the limit on a slow GPU and no further', () => {
    const governor = new ResolutionGovernor({ targetFps: 50, minScale: 0.5 });
    play(governor, 20, 20);
    expect(governor.scale).toBe(0.5);
  });

  it('comes back up when there is time', () => {
    const governor = new ResolutionGovernor({ targetFps: 50, minScale: 0.5 });
    play(governor, 30, 1);
    expect(governor.scale).toBeLessThan(1);
    play(governor, 60, 30);
    expect(governor.scale).toBe(1);
  });

  it('ignores the pause after the page was hidden', () => {
    const governor = new ResolutionGovernor({ targetFps: 50, minScale: 0.5 });
    expect(governor.update(30)).toBe(false);
    expect(governor.scale).toBe(1);
  });
});
