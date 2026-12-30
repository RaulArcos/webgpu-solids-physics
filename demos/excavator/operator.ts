import { LEVERS_AT_REST, type Levers } from './excavator';

type Lever = keyof Levers;
interface Pull {
  readonly lever: Lever;
  readonly direction: 1 | -1;
}

const KEYS: Readonly<Record<string, string>> = {
  KeyW: 'drive+',
  KeyS: 'drive-',
  KeyA: 'steer+',
  KeyD: 'steer-',
  ArrowLeft: 'swing+',
  ArrowRight: 'swing-',
  ArrowUp: 'boom+',
  ArrowDown: 'boom-',
  KeyR: 'stick+',
  KeyF: 'stick-',
  KeyQ: 'bucket-',
  KeyE: 'bucket+',
  Space: 'brake+',
};
/** Sticks hardly ever rest exactly in the middle. */
const DEAD_ZONE = 0.12;

const parse = (name: string): Pull => ({
  lever: name.slice(0, -1) as Lever,
  direction: name.endsWith('+') ? 1 : -1,
});

/** Reads the levers from the keyboard, `[data-lever]` buttons and a gamepad. */
export class Operator {
  /** Everything that is held down, by key code or pointer. */
  readonly #held = new Map<string, string>();
  readonly #buttons: readonly HTMLElement[];

  constructor(buttons: Iterable<HTMLElement>) {
    this.#buttons = [...buttons];
    addEventListener('keydown', (event) => this.#press(event));
    addEventListener('keyup', (event) => this.#release(event.code));
    // Keys let go in another window are never reported here.
    addEventListener('blur', () => {
      this.#held.clear();
      this.#highlight();
    });
    for (const button of this.#buttons) {
      button.addEventListener('pointerdown', (event) => {
        button.setPointerCapture(event.pointerId);
        this.#hold(`pointer ${event.pointerId}`, button.dataset.lever!);
      });
      button.addEventListener('lostpointercapture', (event) => {
        this.#release(`pointer ${event.pointerId}`);
      });
      button.addEventListener('contextmenu', (event) => event.preventDefault());
    }
  }

  read(): Levers {
    const levers: Record<Lever, number> = { ...LEVERS_AT_REST };
    for (const name of new Set(this.#held.values())) {
      const { lever, direction } = parse(name);
      levers[lever] += direction;
    }
    const pad = navigator.getGamepads().find((one) => one?.connected);
    if (pad) {
      const axis = (index: number) => {
        const value = pad.axes[index] ?? 0;
        return Math.abs(value) < DEAD_ZONE ? 0 : value;
      };
      const button = (index: number) => pad.buttons[index]?.value ?? 0;
      // The usual pattern of excavators: left stick for swing and stick, right for boom and bucket.
      levers.swing -= axis(0);
      levers.stick -= axis(1);
      levers.bucket += axis(2);
      levers.boom += axis(3);
      levers.drive += button(7) - button(6) + button(12) - button(13);
      levers.brake += button(0);
      levers.steer += button(4) - button(5) + button(14) - button(15);
    }
    for (const lever of Object.keys(levers) as Lever[]) {
      levers[lever] = Math.min(Math.max(levers[lever], -1), 1);
    }
    return levers;
  }

  #press(event: KeyboardEvent): void {
    const name = KEYS[event.code];
    if (!name || event.ctrlKey || event.metaKey || event.altKey) return;
    // Sliders and lists keep their own keys.
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) {
      return;
    }
    event.preventDefault();
    this.#hold(event.code, name);
  }

  #hold(source: string, name: string): void {
    this.#held.set(source, name);
    this.#highlight();
  }

  #release(source: string): void {
    this.#held.delete(source);
    this.#highlight();
  }

  #highlight(): void {
    const names = new Set(this.#held.values());
    for (const button of this.#buttons) {
      button.classList.toggle('held', names.has(button.dataset.lever!));
    }
  }
}
