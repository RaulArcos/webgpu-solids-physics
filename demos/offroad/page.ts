import { WaterError } from 'webgpu-water-physics';
import type { ChaseCamera } from './chase-camera';
import { language, switchLanguage, text } from './texts';

export const find = <T extends HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;
export const gauge = (name: string) => find(`[data-gauge="${name}"]`);
export const isPressed = (button: HTMLElement) => button.ariaPressed === 'true';

export const ONE_DIGIT = { minimumFractionDigits: 1, maximumFractionDigits: 1 };

export const tonnes = (kilograms: number) =>
  `${(kilograms / 1000).toLocaleString(language, ONE_DIGIT)} t`;
export const kilometresPerHour = (speed: number) =>
  `${(speed * 3.6).toLocaleString(language, ONE_DIGIT)} km/h`;

/** Of seconds, as m:ss.t */
export function minutes(seconds: number | null): string {
  if (seconds === null) return '–';
  const tenths = Math.floor(seconds * 10);
  const rest = new Intl.NumberFormat(language, { ...ONE_DIGIT, minimumIntegerDigits: 2 });
  return `${Math.floor(tenths / 600)}:${rest.format((tenths % 600) / 10)}`;
}

/** Shows the levers and gauges of one machine. */
export function showControlsOf(machine: string, kind: string): void {
  for (const part of document.querySelectorAll<HTMLElement>('[data-for]')) {
    const names = part.dataset.for!.split(' ');
    part.hidden = !names.includes(machine) && !names.includes(kind);
  }
}

/** In place of the canvas, since nothing will be drawn on it. */
export function showError(error: unknown): void {
  console.error(error);
  const isOld = error instanceof WaterError && error.code === 'unsupported';
  const reason = error instanceof Error ? error.message : String(error);
  const message = document.createElement('p');
  message.className = 'error';
  message.textContent = isOld ? text('unsupported') : `${text('failed')} ${reason}`;
  find('canvas').replaceWith(message);
}

/** Starts one simulation after another, so quick changes never leave two of them on one canvas. */
export function createStarter(stop: () => void, start: () => Promise<void>): () => Promise<void> {
  const loading = find('.loading');
  let queue = Promise.resolve();
  return () => {
    queue = queue
      .then(async () => {
        loading.hidden = false;
        stop();
        // Lets the page show that something is going on first.
        await new Promise((resolve) => setTimeout(resolve, 30));
        await start();
      })
      .catch(showError)
      .finally(() => {
        loading.hidden = true;
      });
    return queue;
  };
}

/** Lets the visitor turn and zoom the camera that is there at that moment. */
export function connectCamera(canvas: HTMLCanvasElement, current: () => ChaseCamera | undefined) {
  canvas.addEventListener('pointerdown', () => {
    const camera = current();
    if (camera) camera.goal = null;
  });
  canvas.addEventListener('pointermove', ({ buttons }) => {
    if (buttons > 0) current()?.drag();
  });
  canvas.addEventListener(
    'wheel',
    (event) => {
      event.preventDefault();
      current()?.scroll(event.deltaY);
    },
    { passive: false },
  );
}

export function connectLanguageButton(): void {
  const button = find('[data-language]');
  const name = () => {
    button.textContent = language === 'en' ? 'Español' : 'English';
    button.lang = language === 'en' ? 'es' : 'en';
  };
  button.addEventListener('click', () => {
    switchLanguage();
    name();
  });
  name();
}
