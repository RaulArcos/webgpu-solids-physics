/** Particles a phone starts with. */
const PHONE_PARTICLES = 60_000;

export const isPhone =
  matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;

export function startingParticles(wanted: number, onPhones = PHONE_PARTICLES): number {
  return isPhone ? Math.min(wanted, onPhones) : wanted;
}
