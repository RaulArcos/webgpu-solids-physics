import type { SolidsEmitter } from 'webgpu-solids-physics';
import { runDemo } from '../shared/run-demo';

/** Seconds that each material pours. */
const TURN = 3;

await runDemo({
  particles: 40_000,
  performance: { stepHeight: 'tank' },
  options: () => {
    const nozzle = (x: number, z: number, material: string): SolidsEmitter => ({
      position: [x, 0.92, z],
      velocity: [0, -0.8, 0],
      radius: 0.045,
      material,
    });
    return {
      fill: [{ material: 'dirt', height: 0.1 }],
      maxFill: 0.4,
      emitters: [
        nozzle(-0.45, 0.05, 'sand'),
        nozzle(0.02, -0.12, 'gravel'),
        nozzle(0.48, 0.08, 'snow'),
      ],
    };
  },
  onStart: (solids) => {
    solids.onFrame(() => {
      const turn = Math.floor(solids.time / TURN) % (solids.emitters.length + 1);
      solids.emitters.forEach((emitter, i) => (emitter.enabled = i === turn));
    });
  },
});
