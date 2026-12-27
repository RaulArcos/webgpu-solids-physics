import { SolidsError } from './errors';
import type { PerformancePreset } from './performance';
import type { AppearanceOptions } from './rendering/appearance';
import type { Quality } from './simulation/config';
import { createSolids, type Solids, type SolidsOptions } from './solids';

const STYLES = `
  :host { display: block; aspect-ratio: 16 / 9; }
  :host([hidden]) { display: none; }
  canvas { display: block; width: 100%; height: 100%; }
`;

/**
 * `<webgpu-solids>`: the simulation as a plain HTML tag.
 *
 * Attributes are read when the element is added to the page. Children are shown instead if WebGPU
 * is not available. Fires `ready` once `solids` can be used, or `error` with a `SolidsError` in
 * `detail`.
 */
export class WebGPUSolidsElement extends HTMLElement {
  #solids: Solids | null = null;
  /** Identifies the current start, so one that finishes after removal can be dropped. */
  #session: symbol | null = null;

  /** The running simulation, or null before `ready`. */
  get solids(): Solids | null {
    return this.#solids;
  }

  connectedCallback(): void {
    void this.#start();
  }

  disconnectedCallback(): void {
    this.#session = null;
    this.#solids?.destroy();
    this.#solids = null;
  }

  async #start(): Promise<void> {
    const session = Symbol('session');
    this.#session = session;
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    const canvas = document.createElement('canvas');
    root.replaceChildren(style, canvas);

    try {
      const solids = await createSolids(canvas, {
        ...this.#readOptions(),
        onError: (error) => this.#fail(error),
      });
      if (this.#session !== session) {
        solids.destroy();
        return;
      }
      this.#solids = solids;
      this.dispatchEvent(new Event('ready'));
    } catch (error) {
      if (this.#session === session) this.#fail(error);
    }
  }

  #fail(error: unknown): void {
    this.#solids = null;
    this.shadowRoot?.querySelector('canvas')?.replaceWith(document.createElement('slot'));
    this.dispatchEvent(new CustomEvent('error', { detail: error }));
  }

  #readOptions(): SolidsOptions {
    const text = (name: string) => this.getAttribute(name) ?? undefined;
    const number = (name: string) => {
      const value = this.getAttribute(name);
      if (value === null) return undefined;
      if (value.trim() === '' || !Number.isFinite(Number(value))) {
        throw new SolidsError('invalid-option', `${name}="${value}" is not a number`);
      }
      return Number(value);
    };

    const floorColor = text('floor-color');
    const background = text('background');
    const appearance: AppearanceOptions = {
      ...(floorColor && { floorColor: floorColor === 'none' ? null : floorColor }),
      ...(background && { background }),
    };
    const interactive = this.getAttribute('interactive') !== 'false';
    return {
      tank: {
        width: number('tank-width') ?? 2,
        height: number('tank-height') ?? 1,
        depth: number('tank-depth') ?? 1,
      },
      fill: number('fill'),
      material: text('material'),
      particles: number('particles'),
      // Unknown names are rejected by createSolids.
      quality: text('quality') as Quality | undefined,
      performance: text('performance') as PerformancePreset | undefined,
      interaction: { stir: interactive, orbit: interactive },
      appearance,
    };
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'webgpu-solids': WebGPUSolidsElement;
  }
}

if (!customElements.get('webgpu-solids')) {
  customElements.define('webgpu-solids', WebGPUSolidsElement);
}
