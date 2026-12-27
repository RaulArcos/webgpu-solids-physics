import { isPhone } from '../shared/device-speed';

export type Detail = 'low' | 'medium' | 'high' | 'ultra';

/** Metres along each side of a grid cell. The bucket has to be a few cells wide to hold anything. */
export const CELL_SIZE: Readonly<Record<Detail, number>> = {
  low: 0.27,
  medium: 0.235,
  high: 0.2,
  ultra: 0.17,
};

/** A first guess from the kind of graphics card. */
export async function guessDetail(): Promise<Detail> {
  if (isPhone) return 'low';
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  const vendor = adapter?.info.vendor ?? '';
  if (vendor === 'nvidia') return 'high';
  return vendor === 'apple' ? 'medium' : 'low';
}
