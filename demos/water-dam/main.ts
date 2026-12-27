import { runWaterDemo } from '../shared/run-water-demo';

/** A ridge across the tank, with a notch where the water starts to run over. */
const dam = (x: number, z: number) => {
  const crest = 0.4 - 0.1 * Math.exp(-((z / 0.12) ** 2));
  return Math.max(Math.min(crest, 0.52 - Math.abs(x + 0.35) * 0.9), 0.06);
};

await runWaterDemo({
  particles: 90_000,
  solids: () => ({ fill: [{ material: 'dampSand', height: dam }], maxFill: 0.4 }),
  water: () => ({
    tank: { width: 2.4, height: 0.8, depth: 0.9 },
    fill: [{ min: [-1.2, 0, -0.45], max: [-0.4, 0.42, 0.45] }],
    // Keeps the lake full for as long as the dam holds.
    emitters: [{ position: [-1.12, 0.5, 0], velocity: [0.3, -0.3, 0], radius: 0.09 }],
    camera: { azimuth: 48, elevation: 30 },
  }),
});
