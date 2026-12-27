import { runWaterDemo } from '../shared/run-water-demo';

/** Seconds that each nozzle stays open. */
const OPEN = 6;

await runWaterDemo({
  particles: 110_000,
  solids: () => ({
    fill: [{ material: 'gravel', height: 0.05 }],
    maxFill: 0.3,
    emitters: [
      { position: [-0.4, 0.75, 0], velocity: [0, -0.8, 0], radius: 0.06, material: 'sand' },
      { position: [0.45, 0.75, 0], velocity: [0, -0.8, 0], radius: 0.06, material: 'gravel' },
    ],
  }),
  water: () => ({
    tank: { width: 1.8, height: 0.8, depth: 0.9 },
    fill: [{ min: [-0.9, 0, -0.45], max: [0.9, 0.4, 0.45] }],
  }),
  onStart: (water, layer) => {
    water.onFrame(() => {
      for (const emitter of layer.emitters) emitter.enabled = water.time < OPEN;
    });
  },
});
