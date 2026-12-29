import {
  createSolids,
  type PerformanceOptions,
  type Solids,
  type SolidsOptions,
} from 'webgpu-solids-physics';
import { isPhone, startingParticles } from './device-speed';
import { hideLoadingOnceDrawn, showLoading } from './loading';
import { Panel, presetOptions, type Settings, type Watched } from './panel';
import { showError } from './show-error';

const PHONE_OPTIONS: SolidsOptions = {
  // The screens are so fine that extra pixels only cost time.
  pixelRatio: 1.25,
  // Phones often draw at 30 fps, for example to save battery.
  realTimeFps: 28,
};

/** A simulation that the panel can restart and destroy. */
export interface Running extends Watched {
  reset(): void;
  destroy(): void;
}

export interface Stage<T extends Running> {
  /** Particles to start with. Phones get fewer, and the panel can change it. */
  particles: number;
  /** For demos that do not work with as few as phones usually get. */
  phoneParticles?: number;
  performance?: PerformanceOptions;
  create: (canvas: HTMLCanvasElement, settings: Settings) => Promise<T>;
  /** Applies the settings that can change while it runs. */
  apply: (running: T, settings: Settings) => void;
  /** Called after the panel put everything back to how it started. */
  onReset?: () => void;
}

/** Runs something in the page's canvas, with the stats and settings panel on top. */
export async function runStage<T extends Running>(stage: Stage<T>): Promise<void> {
  const canvas = document.querySelector('canvas')!;
  let running: T | null = null;

  const start = async (settings: Settings) => {
    showLoading();
    running?.destroy();
    running = null;
    running = await stage.create(canvas, settings);
    stage.apply(running, settings);
    panel.watch(running);
    hideLoadingOnceDrawn(running);
    // For trying things in the console.
    Object.assign(globalThis, { running });
  };

  // Starts run one after another, so quick changes never leave two simulations on one canvas.
  let queue = Promise.resolve();
  const restart = () => {
    queue = queue.then(() => start(panel.settings)).catch(showError);
    return queue;
  };

  const panel = new Panel(
    {
      particles: startingParticles(stage.particles, stage.phoneParticles),
      gravity: 9.81,
      grain: 1,
      performance: {
        ...presetOptions(isPhone ? 'fast' : 'balanced'),
        timings: true,
        ...stage.performance,
      },
    },
    {
      onRestart: () => {
        running?.reset();
        stage.onReset?.();
      },
      onChange: (settings, needsRestart) => {
        if (needsRestart) void restart();
        else if (running) stage.apply(running, settings);
      },
    },
  );
  await restart();
}

export interface Demo {
  particles: number;
  /** For demos that do not work with as few as phones usually get. */
  phoneParticles?: number;
  performance?: PerformanceOptions;
  /** Called for every new simulation, so each one gets its own colliders and emitters. */
  options: (settings: Settings) => SolidsOptions;
  onStart?: (solids: Solids) => void;
  onReset?: () => void;
}

export function runDemo({
  particles,
  performance,
  options,
  onStart,
  onReset,
  phoneParticles,
}: Demo): Promise<void> {
  return runStage<Solids>({
    onReset,
    particles,
    phoneParticles,
    performance,
    create: async (canvas, settings) => {
      const solids = await createSolids(canvas, {
        ...options(settings),
        particles: settings.particles,
        performance: settings.performance,
        ...(isPhone && PHONE_OPTIONS),
        onError: showError,
      });
      onStart?.(solids);
      return solids;
    },
    apply: (solids, settings) => {
      solids.gravity = [0, -settings.gravity, 0];
      solids.setAppearance({ grain: settings.grain });
    },
  });
}
