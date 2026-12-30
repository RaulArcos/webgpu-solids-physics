import { toLine, type Place } from '../shared/shapes';

/** Metres from the middle of the course at which one has left it, and still gets past a gate. */
const WIDE = 9;
/** One has to come past all of these in order, so there are no short cuts. */
const GATES = 12;

/** Times the laps on a closed course. */
export class Lap {
  /** Seconds since the start line, or null before it. */
  time: number | null = null;
  best: number | null = null;
  last: number | null = null;
  readonly #course: readonly Place[];
  readonly #length: number;
  #next = 0;
  #before = 0;

  /** The course starts and ends at the start line. */
  constructor(course: readonly Place[]) {
    this.#course = course;
    this.#length = course
      .slice(1)
      .reduce((sum, [x, z], i) => sum + Math.hypot(x - course[i]![0], z - course[i]![1]), 0);
  }

  /** Call every frame with where the machine is. */
  update([x, z]: Place, elapsed: number): void {
    if (this.time !== null) this.time += elapsed;
    const { distance, along } = toLine(x, z, this.#course);
    const share = along / this.#length;
    const before = this.#before;
    this.#before = share;
    if (distance > WIDE) return;
    if (this.#next === 0) {
      // Over the line, forwards.
      if (!(before > 0.9 && share < 0.1)) return;
      if (this.time !== null) {
        this.last = this.time;
        this.best = Math.min(this.best ?? Infinity, this.time);
      }
      this.time = 0;
      this.#next = 1;
      return;
    }
    const gate = this.#next / GATES;
    if (share >= gate && share < gate + 1 / GATES) this.#next = (this.#next + 1) % GATES;
  }

  /** Gives up the lap. The best time stays. */
  cancel(): void {
    this.time = null;
    this.#next = 0;
    this.#before = 0;
  }
}
