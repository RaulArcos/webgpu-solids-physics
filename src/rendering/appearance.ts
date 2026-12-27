import type { Vec3 } from '../math/vec3';
import { parseColor } from './color';

/** Colors are `#rgb` or `#rrggbb`. Those of the grains are part of each material. */
export interface AppearanceOptions {
  /** Color of the tiled floor, or `null` for no floor. */
  floorColor?: string | null;
  colliderColor?: string;
  /** How much single grains stand out. 1 is normal and 0 is a smooth surface. */
  grain?: number;
  /** `transparent` lets the page show through the canvas. */
  background?: string;
}

/** Appearance in the linear units the shaders use. */
export interface ResolvedAppearance {
  readonly floor: Vec3 | null;
  readonly solid: Vec3;
  readonly grain: number;
  readonly background: readonly [number, number, number, number];
}

export function resolveAppearance(options: AppearanceOptions): ResolvedAppearance {
  const {
    floorColor = '#d3dcdb',
    colliderColor = '#3f7fa6',
    grain = 1,
    background = 'transparent',
  } = options;
  return {
    floor: floorColor === null ? null : parseColor(floorColor),
    solid: parseColor(colliderColor),
    grain: Math.max(grain, 0),
    background: background === 'transparent' ? [0, 0, 0, 0] : [...parseColor(background), 1],
  };
}
