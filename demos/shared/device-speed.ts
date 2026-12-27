/** Particles a phone starts with. */
const PHONE_PARTICLES = 60_000;

export const isPhone =
  matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;

export function startingParticles(wanted: number): number {
  return isPhone ? Math.min(wanted, PHONE_PARTICLES) : wanted;
}
