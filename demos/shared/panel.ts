import type { PerformanceOptions, PerformancePreset } from 'webgpu-solids-physics';
import { gpuName } from './gpu-name';

/** What the panel needs from a running simulation. Both engines have it. */
export interface Watched {
  readonly time: number;
  readonly particleCount: number;
  readonly resolutionScale?: number;
  readonly timings?: ReadonlyMap<string, number>;
  onFrame(callback: () => void): () => void;
}

export interface Settings {
  particles: number;
  /** m/s² downwards */
  gravity: number;
  /** 1 is normal, 0 is a smooth surface. */
  grain: number;
  performance: PerformanceOptions;
}

type Numbers = Exclude<keyof Settings, 'performance'>;

interface Slider {
  readonly key: Numbers;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  /** Spreads the slider evenly over orders of magnitude. */
  readonly logarithmic?: boolean;
  readonly format: (value: number) => string;
}

const SLIDERS: readonly Slider[] = [
  {
    key: 'particles',
    label: 'Particles',
    min: 10_000,
    max: 1_000_000,
    logarithmic: true,
    format: (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : `${Math.round(v / 1000)}k`),
  },
  { key: 'gravity', label: 'Gravity', min: 1, max: 15, format: (v) => `${v.toFixed(1)} m/s²` },
  { key: 'grain', label: 'Grain', min: 0, max: 2, format: (v) => `${Math.round(v * 100)}%` },
];

/** One switch or list per optimization. The first value of a list is the plain one. */
const CHOICES: readonly {
  readonly key: Exclude<keyof PerformanceOptions, 'preset' | 'focus' | 'timings' | 'sleepSpeed'>;
  readonly label: string;
  readonly values: readonly (readonly [label: string, value: number | boolean | string])[];
}[] = [
  {
    key: 'sleep',
    label: 'Sleep at rest',
    values: [
      ['Off', false],
      ['On', true],
    ],
  },
  {
    key: 'activeLists',
    label: 'Skip sleeping',
    values: [
      ['Off', false],
      ['On', true],
    ],
  },
  {
    key: 'sortEvery',
    label: 'Sort particles',
    values: [
      ['Off', 0],
      ['Every 4', 4],
      ['Every 12', 12],
      ['Every 30', 30],
    ],
  },
  {
    key: 'packParticles',
    label: 'Packed particles',
    values: [
      ['Off', false],
      ['On', true],
    ],
  },
  {
    key: 'cullHidden',
    label: 'Skip hidden',
    values: [
      ['Off', false],
      ['On', true],
    ],
  },
  {
    key: 'stepMargin',
    label: 'Step margin',
    values: [
      ['0.5', 0.5],
      ['0.6', 0.6],
      ['0.65', 0.65],
      ['0.7', 0.7],
    ],
  },
  {
    key: 'stepHeight',
    label: 'Step based on',
    values: [
      ['Tank', 'tank'],
      ['Fill', 'fill'],
    ],
  },
  {
    key: 'firmness',
    label: 'Firm ground',
    values: [
      ['Normal', 1],
      ['2×', 2],
      ['3×', 3],
      ['5×', 5],
    ],
  },
  {
    key: 'smoothMotion',
    label: 'Smooth motion',
    values: [
      ['Off', false],
      ['On', true],
    ],
  },
  {
    key: 'halfSurface',
    label: 'Half-size surface',
    values: [
      ['Off', false],
      ['On', true],
    ],
  },
  {
    key: 'lightEvery',
    label: 'Shadow updates',
    values: [
      ['Every frame', 1],
      ['Every 2nd', 2],
      ['Every 3rd', 3],
    ],
  },
  {
    key: 'autoResolution',
    label: 'Auto resolution',
    values: [
      ['Off', false],
      ['On', true],
    ],
  },
];

/** What each preset does, so the switches can show it. Matches `PRESETS` in performance.ts. */
const PRESETS: Readonly<Record<PerformancePreset, PerformanceOptions>> = {
  quality: {
    stepHeight: 'tank',
    stepMargin: 0.5,
    halfSurface: false,
    lightEvery: 1,
    autoResolution: false,
  },
  balanced: {
    stepHeight: 'fill',
    stepMargin: 0.5,
    halfSurface: false,
    lightEvery: 2,
    autoResolution: false,
  },
  fast: {
    stepHeight: 'fill',
    stepMargin: 0.65,
    halfSurface: true,
    lightEvery: 3,
    autoResolution: true,
  },
};
const ALWAYS_ON: PerformanceOptions = {
  sleep: true,
  activeLists: true,
  sortEvery: 12,
  packParticles: true,
  cullHidden: true,
  firmness: 1,
  smoothMotion: true,
};

export function presetOptions(preset: PerformancePreset): PerformanceOptions {
  return { preset, ...ALWAYS_ON, ...PRESETS[preset] };
}

const STATS = ['GPU', 'Frame rate', 'Speed', 'Particles', 'Resolution'] as const;
const STATS_INTERVAL_MS = 500;
const SLIDER_STEPS = 1000;

export interface PanelCallbacks {
  /** `needsRestart` is true for settings that are read only at the start. */
  onChange: (settings: Settings, needsRestart: boolean) => void;
  onRestart: () => void;
}

/** Live stats and settings, shown on top of every full-window demo. */
export class Panel {
  readonly settings: Settings;
  readonly #defaults: Settings;
  readonly #stats = new Map<string, HTMLElement>();
  readonly #timings = element('dl');
  /** Settings that need a new simulation wait for it. */
  readonly #apply: HTMLButtonElement;
  readonly #refreshers: (() => void)[] = [];
  #watched: Watched | null = null;
  #frames = 0;
  #since = performance.now();
  #simulatedSince = 0;

  constructor(defaults: Settings, callbacks: PanelCallbacks) {
    this.#defaults = structuredClone(defaults);
    this.settings = structuredClone(defaults);

    const root = element('details', { className: 'panel', open: innerWidth > 900 });
    root.append(element('summary', { textContent: 'Stats and settings' }));
    const list = element('dl');
    for (const name of STATS) {
      const value = element('dd', { textContent: '…' });
      this.#stats.set(name, value);
      list.append(element('dt', { textContent: name }), value);
    }
    this.#stats.get('GPU')!.textContent = gpuName();
    root.append(list);
    for (const slider of SLIDERS) root.append(this.#createSlider(slider, callbacks.onChange));
    root.append(this.#createPerformance());

    this.#apply = element('button', {
      type: 'button',
      className: 'apply',
      textContent: 'Apply',
      disabled: true,
    });
    this.#apply.addEventListener('click', () => {
      this.#apply.disabled = true;
      callbacks.onChange(this.settings, true);
    });
    root.append(this.#apply);

    const reset = element('button', { type: 'button', textContent: 'Reset settings' });
    reset.addEventListener('click', () => {
      Object.assign(this.settings, structuredClone(this.#defaults));
      this.#refresh();
      this.#apply.disabled = true;
      callbacks.onChange(this.settings, true);
    });
    const restart = element('button', { type: 'button', textContent: 'Restart' });
    restart.addEventListener('click', callbacks.onRestart);
    const actions = element('div', { className: 'actions' });
    actions.append(restart, reset);
    root.append(actions);
    document.body.append(root);
  }

  /** Points the stats at a new simulation. */
  watch(watched: Watched): void {
    this.#watched = watched;
    this.#startInterval();
    watched.onFrame(() => this.#countFrame());
  }

  #refresh(): void {
    this.#refreshers.forEach((refresh) => refresh());
  }

  #startInterval(): void {
    this.#frames = 0;
    this.#since = performance.now();
    this.#simulatedSince = this.#watched?.time ?? 0;
  }

  #countFrame(): void {
    this.#frames++;
    const elapsed = performance.now() - this.#since;
    const watched = this.#watched;
    if (elapsed < STATS_INTERVAL_MS || !watched) return;

    const show = (name: (typeof STATS)[number], text: string) => {
      this.#stats.get(name)!.textContent = text;
    };
    const speed = ((watched.time - this.#simulatedSince) * 1000) / elapsed;
    const fps = Math.round((this.#frames * 1000) / elapsed);
    show('Frame rate', `${fps} fps, ${(elapsed / this.#frames).toFixed(1)} ms`);
    show('Speed', `${Math.min(100, Math.round(speed * 100))}% of real time`);
    show('Particles', watched.particleCount.toLocaleString('en'));
    show('Resolution', `${Math.round((watched.resolutionScale ?? 1) * 100)}%`);
    this.#timings.replaceChildren(
      ...[...(watched.timings ?? [])].flatMap(([name, milliseconds]) => [
        element('dt', { textContent: `GPU ${name}` }),
        element('dd', { textContent: `${milliseconds.toFixed(2)} ms` }),
      ]),
    );
    this.#startInterval();
  }

  #createPerformance(): HTMLElement {
    const group = element('details', { className: 'group' });
    group.append(element('summary', { textContent: 'Performance' }));

    const presets = Object.keys(PRESETS) as PerformancePreset[];
    group.append(
      this.#createSelect(
        'Preset',
        presets,
        () => presets.indexOf(this.settings.performance.preset ?? 'balanced'),
        (index) => {
          const { focus, timings } = this.settings.performance;
          this.settings.performance = { ...presetOptions(presets[index]!), focus, timings };
          this.#refresh();
          this.#apply.disabled = false;
        },
      ),
    );
    for (const { key, label, values } of CHOICES) {
      group.append(
        this.#createSelect(
          label,
          values.map(([name]) => name),
          () => values.findIndex(([, value]) => value === this.settings.performance[key]),
          (index) => {
            Object.assign(this.settings.performance, { [key]: values[index]![1] });
            this.#apply.disabled = false;
          },
        ),
      );
    }
    group.append(this.#timings);
    return group;
  }

  #createSelect(
    label: string,
    names: readonly string[],
    selected: () => number,
    onSelect: (index: number) => void,
  ): HTMLElement {
    const select = element('select');
    select.append(...names.map((name) => element('option', { textContent: name })));
    const refresh = () => (select.selectedIndex = selected());
    refresh();
    this.#refreshers.push(refresh);
    select.addEventListener('change', () => onSelect(select.selectedIndex));
    return field(label, select);
  }

  #createSlider(slider: Slider, onChange: PanelCallbacks['onChange']): HTMLElement {
    const { key, min, max, logarithmic } = slider;
    const toValue = (t: number) => (logarithmic ? min * (max / min) ** t : min + (max - min) * t);
    const toPosition = (value: number) =>
      logarithmic ? Math.log(value / min) / Math.log(max / min) : (value - min) / (max - min);

    const input = element('input', { type: 'range', min: '0', max: String(SLIDER_STEPS) });
    const output = element('output');
    const refresh = () => {
      input.value = String(toPosition(this.settings[key]) * SLIDER_STEPS);
      output.textContent = slider.format(this.settings[key]);
    };
    refresh();
    this.#refreshers.push(refresh);

    input.addEventListener('input', () => {
      this.settings[key] = toValue(Number(input.value) / SLIDER_STEPS);
      output.textContent = slider.format(this.settings[key]);
      if (key === 'particles') this.#apply.disabled = false;
      else onChange(this.settings, false);
    });
    return field(slider.label, output, input);
  }
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  properties: Partial<HTMLElementTagNameMap[K]> = {},
): HTMLElementTagNameMap[K] {
  return Object.assign(document.createElement(tag), properties);
}

function field(name: string, ...controls: HTMLElement[]): HTMLElement {
  const label = element('label', { className: 'field' });
  label.append(element('span', { textContent: name }), ...controls);
  return label;
}
