import {
  createSolidsLayer,
  type SolidsLayer,
  type SolidsLayerOptions,
} from 'webgpu-solids-physics/water';
import { createWater, type Water, type WaterOptions } from 'webgpu-water-physics';
import type { PerformanceOptions } from 'webgpu-solids-physics';
import { isPhone } from './device-speed';
import { runStage } from './run-demo';
import { showError } from './show-error';

export interface WaterDemo {
  /** Particles of water. How many grains there are follows from the same grid. */
  particles: number;
  performance?: PerformanceOptions;
  solids: () => SolidsLayerOptions;
  water: () => WaterOptions;
  onStart?: (water: Water, layer: SolidsLayer) => void;
}

/** Runs loose material and water in one tank. */
export function runWaterDemo(demo: WaterDemo): Promise<void> {
  return runStage({
    particles: demo.particles,
    performance: demo.performance,
    create: async (canvas, settings) => {
      const layer = createSolidsLayer({ ...demo.solids(), performance: settings.performance });
      const water = await createWater(canvas, {
        ...demo.water(),
        particles: settings.particles,
        extensions: [layer],
        ...(isPhone && { pixelRatio: 1.25, realTimeFps: 28 }),
        onError: showError,
      });
      demo.onStart?.(water, layer);
      return {
        water,
        layer,
        get time() {
          return water.time;
        },
        get particleCount() {
          return water.particleCount + layer.particleCount;
        },
        onFrame: (callback: () => void) => water.onFrame(callback),
        reset: () => water.reset(),
        destroy: () => water.destroy(),
      };
    },
    apply: ({ water, layer }, settings) => {
      water.gravity = [0, -settings.gravity, 0];
      layer.setAppearance({ grain: settings.grain });
    },
  });
}
