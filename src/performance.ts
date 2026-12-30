import { SolidsError } from './errors';
import { DEFAULT_STEP_MARGIN } from './simulation/config';
import type { Focus } from './simulation/seeding';

/** Lowers the resolution when frames take too long, and raises it again when there is time. */
export interface AutoResolution {
  /** Frame rate to hold. */
  targetFps?: number;
  /** Smallest share of the full resolution to go down to, 0 to 1. */
  minScale?: number;
}

/**
 * Every optimization is a separate setting. `preset` picks a starting point and the others change
 * it. All of them are read once, when the simulation is created.
 */
export interface PerformanceOptions {
  /**
   * `quality` turns on nothing that could be seen or felt. `balanced`, the default, adds what is
   * very hard to notice. `fast` turns on everything, for phones and slow GPUs.
   */
  preset?: PerformancePreset;

  /** Material that has come to rest stops costing time, until something disturbs it. */
  sleep?: boolean;
  /** Speed in m/s below which material counts as resting. Higher falls asleep sooner. */
  sleepSpeed?: number;
  /**
   * With `sleep`: keeps lists of what is awake, so the solver does not even look at the rest. Costs
   * a little when nearly everything moves.
   */
  activeLists?: boolean;
  /** Frames between sorting the particles in memory, which makes the solver faster. 0 for never. */
  sortEvery?: number;
  /** Stores particles in 80 bytes instead of 112. */
  packParticles?: boolean;
  /** Skips drawing particles that are buried inside the pile. */
  cullHidden?: boolean;
  /**
   * Close to the camera, where loose particles would be more pixels wide than this, each is drawn as 8 smaller
   * ones that follow its motion. 0 is never.
   */
  largestGrain?: number;

  /**
   * Share of a grid cell that a pressure wave may cross per step, 0.1 to 0.7. Higher means fewer
   * and longer steps. Hard impacts get a little softer.
   */
  stepMargin?: number;
  /**
   * What the length of a step is based on: the height of the `tank`, or that of the `fill`, which
   * is faster. Material that later piles up higher than it started squashes slightly.
   */
  stepHeight?: 'tank' | 'fill';
  /**
   * How little the material gives under a load. 1 is enough for piles that only carry themselves.
   * Heavy machines need more, or they sink in. 4 takes twice as many steps as 1.
   */
  firmness?: number;
  /** Draws particles slightly ahead of the solver, so long steps still look smooth. */
  smoothMotion?: boolean;
  /** Smooths the surface at half the resolution. Grains and edges stay sharp. */
  halfSurface?: boolean;
  /** Updates shadows only every this many frames. */
  lightEvery?: number;
  /** Adapts the resolution to the speed of the GPU. */
  autoResolution?: boolean | AutoResolution;
  /**
   * Uses particles only where things happen. Everything deeper, or further from the middle, becomes
   * solid ground that looks the same and costs next to nothing, but cannot be moved.
   */
  focus?: Focus;

  /** Measures the GPU time of each stage. Read it from `timings`. */
  timings?: boolean;
}

export type PerformancePreset = 'quality' | 'balanced' | 'fast';

export interface ResolvedPerformance extends Required<
  Omit<PerformanceOptions, 'preset' | 'autoResolution' | 'focus' | 'sleepSpeed'>
> {
  readonly sleepSpeed: number;
  readonly autoResolution: Required<AutoResolution> | null;
  readonly focus: Focus | undefined;
}

const DEFAULT_AUTO_RESOLUTION: Required<AutoResolution> = { targetFps: 50, minScale: 0.5 };

const QUALITY: ResolvedPerformance = {
  sleep: true,
  sleepSpeed: 0.01,
  activeLists: true,
  sortEvery: 12,
  packParticles: true,
  cullHidden: true,
  largestGrain: 12,
  stepMargin: DEFAULT_STEP_MARGIN,
  stepHeight: 'tank',
  firmness: 1,
  smoothMotion: true,
  halfSurface: false,
  lightEvery: 1,
  autoResolution: null,
  focus: undefined,
  timings: false,
};

const PRESETS: Readonly<Record<PerformancePreset, ResolvedPerformance>> = {
  quality: QUALITY,
  balanced: { ...QUALITY, sleepSpeed: 0.02, stepHeight: 'fill', lightEvery: 2 },
  fast: {
    ...QUALITY,
    sleepSpeed: 0.03,
    stepHeight: 'fill',
    stepMargin: 0.65,
    halfSurface: true,
    lightEvery: 3,
    autoResolution: DEFAULT_AUTO_RESOLUTION,
  },
};

export function resolvePerformance(
  options: PerformancePreset | PerformanceOptions = {},
): ResolvedPerformance {
  const { preset = 'balanced', ...changes } =
    typeof options === 'string' ? { preset: options } : options;
  if (!(preset in PRESETS)) {
    throw new SolidsError('invalid-option', `Unknown performance preset "${String(preset)}"`);
  }
  const { autoResolution, ...rest } = changes;
  const given = Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined));
  const resolved = { ...PRESETS[preset], ...given };
  if (!(resolved.sortEvery >= 0 && resolved.lightEvery >= 1 && resolved.sleepSpeed > 0)) {
    throw new SolidsError(
      'invalid-option',
      'sortEvery must be at least 0, lightEvery at least 1 and sleepSpeed above 0',
    );
  }
  return {
    ...resolved,
    sortEvery: Math.round(resolved.sortEvery),
    ...(autoResolution !== undefined && {
      autoResolution: autoResolution
        ? { ...DEFAULT_AUTO_RESOLUTION, ...(autoResolution === true ? {} : autoResolution) }
        : null,
    }),
  };
}

const SCALES = [1, 0.85, 0.7, 0.6, 0.5, 0.4, 0.3, 0.25] as const;
/** Seconds of frames to look at before a decision. */
const WINDOW_SECONDS = 0.7;
/** Longer frames mean that the page was in the background. */
const LONGEST_FRAME_SECONDS = 1;
/** Seconds to hold the frame rate before trying a higher resolution. Doubles when that fails. */
const FIRST_PATIENCE = 4;
const LONGEST_PATIENCE = 60;

/** Decides on the resolution from how long frames take. */
export class ResolutionGovernor {
  readonly #options: Required<AutoResolution>;
  #step = 0;
  #seconds = 0;
  #frames = 0;
  #calm = 0;
  #patience = FIRST_PATIENCE;
  #justRaised = false;

  constructor(options: Required<AutoResolution>) {
    if (!(options.targetFps > 0 && options.minScale > 0 && options.minScale <= 1)) {
      throw new SolidsError(
        'invalid-option',
        'autoResolution needs a targetFps above 0 and a minScale from 0 to 1',
      );
    }
    this.#options = options;
  }

  /** Share of the full resolution to use. */
  get scale(): number {
    return Math.max(SCALES[this.#step]!, this.#options.minScale);
  }

  /** Call once per frame. Returns true when `scale` changed. */
  update(elapsed: number): boolean {
    if (elapsed <= 0 || elapsed > LONGEST_FRAME_SECONDS) return false;
    this.#seconds += elapsed;
    this.#frames++;
    if (this.#seconds < WINDOW_SECONDS) return false;
    const fps = this.#frames / this.#seconds;
    const seconds = this.#seconds;
    this.#seconds = 0;
    this.#frames = 0;

    const before = this.scale;
    if (fps < this.#options.targetFps) {
      // A step up that did not work out. Wait longer before the next try.
      if (this.#justRaised) this.#patience = Math.min(this.#patience * 2, LONGEST_PATIENCE);
      this.#justRaised = false;
      this.#calm = 0;
      if (before > this.#options.minScale && this.#step < SCALES.length - 1) this.#step++;
    } else {
      this.#calm += seconds;
      if (this.#calm >= this.#patience && this.#step > 0) {
        this.#step--;
        this.#calm = 0;
        this.#justRaised = true;
      }
    }
    return this.scale !== before;
  }
}
