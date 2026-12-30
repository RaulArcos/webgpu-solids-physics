import type { State } from './protocol';

/** Milliseconds that it goes on in a straight line when nothing new comes in. */
const LONGEST_GUESS = 120;
/** Milliseconds to either side from which poses are averaged, and at least so many intervals. */
const SMOOTHING = 70;
const SMOOTHING_INTERVALS = 1.6;
/** Milliseconds that it is shown in the past on top of what the network needs, and at most. */
const SPARE = 30;
const LONGEST_DELAY = 500;
/** How fast that changes at most, as a share of the time that passes. Nobody sees 6 %. */
const DELAY_PACE = 0.06;
/** Share of the worst delay so far that is forgotten with every pose. */
const FORGET = 0.006;
/** Milliseconds per pose that the clocks may drift apart. */
const CLOCK_DRIFT = 0.01;
/** Metres. A larger jump is a restart, and a smaller one is glided over. */
const LONGEST_JUMP = 4;
const NOTICEABLE_JUMP = 0.02;
const GLIDE_MS = 150;
const MAX_SAMPLES = 60;
const LONGEST_INTERVAL = 300;

interface Moment {
  readonly values: readonly number[];
  /** Per millisecond. */
  readonly speeds: readonly number[];
}

interface Sample {
  readonly time: number;
  readonly values: readonly number[];
}

/**
 * Turns the poses of someone else, which arrive unevenly, into smooth motion.
 *
 * It shows them a moment in the past, as short as the connection allows, and draws a straight line
 * through the poses around that moment. The line evens out that poses are also not measured evenly.
 */
export class Track {
  readonly #samples: Sample[] = [];
  /** Milliseconds from the clock of the sender to ours, with the shortest time on the way. */
  #offset = Infinity;
  /** Milliseconds between poses, and how late they can be. */
  #interval = 33;
  #lateness = 0;
  #delay: number | null = null;
  /** Where the poses last put it, and how fast it went. */
  #last: (Moment & { readonly at: number }) | null = null;
  /** How far what is shown is off that, which gets less and less. */
  #error: readonly number[] = [];
  #errorSpeed: readonly number[] = [];
  #state: State | null = null;

  /** `from` is where it was seen last, so that it goes on from there. */
  constructor(from: State | null = null, now = 0) {
    if (!from) return;
    this.#state = from;
    const values = toValues(from);
    this.#last = { at: now, values, speeds: values.map(() => 0) };
  }

  /** Milliseconds in the past that it is shown. */
  get delay(): number {
    return this.#delay ?? 0;
  }

  /** `time` is on the clock of the sender, `now` on ours. */
  add(state: State, time: number, now: number): void {
    const last = this.#samples.at(-1);
    if (last && time <= last.time) return;
    const offset = now - time;
    // The quickest message tells the most. A late one was held up somewhere.
    this.#offset = Math.min(this.#offset + CLOCK_DRIFT, offset);
    this.#lateness = Math.max(this.#lateness * (1 - FORGET), offset - this.#offset);
    // Longer than that, it was at rest.
    if (last && time - last.time < LONGEST_INTERVAL) {
      this.#interval += (time - last.time - this.#interval) * 0.1;
    }
    this.#samples.push({ time, values: toValues(state, last?.values) });
    if (this.#samples.length > MAX_SAMPLES) this.#samples.shift();
  }

  /** What to show, or null before there is anything. The same object as before if nothing moved. */
  at(now: number): State | null {
    const next = this.#follow(now);
    if (!next) return this.#state;
    const last = this.#last;
    this.#last = { ...next, at: now };
    if (last) this.#glide(last, next, now - last.at);
    const values = next.values.map((value, i) => value + (this.#error[i] ?? 0));
    const shown = this.#state && toValues(this.#state, values);
    if (!shown || values.some((value, i) => Math.abs(value - shown[i]!) > 1e-5)) {
      this.#state = toState(values);
    }
    return this.#state;
  }

  /** Spreads a jump over a moment, for example when it had to guess for too long. */
  #glide(from: Moment, to: Moment, passed: number): void {
    const off = to.values.map(
      (value, i) => from.values[i]! + ((from.speeds[i]! + to.speeds[i]!) / 2) * passed - value,
    );
    const jump = Math.hypot(off[0]!, off[1]!, off[2]!);
    if (jump > LONGEST_JUMP) {
      this.#error = this.#errorSpeed = [];
      return;
    }
    const isNoticeable = Math.max(jump, Math.hypot(...off.slice(3))) > NOTICEABLE_JUMP;
    // A spring that does not swing, so that it also starts and ends without a jerk.
    const fade = Math.exp(-passed / GLIDE_MS);
    const before = off.map((_, i) => this.#error[i] ?? 0);
    const speeds = off.map((_, i) => this.#errorSpeed[i] ?? 0);
    const pulls = before.map((error, i) => speeds[i]! + error / GLIDE_MS);
    this.#error = before.map(
      (error, i) => (error + pulls[i]! * passed) * fade + (isNoticeable ? off[i]! : 0),
    );
    this.#errorSpeed = speeds.map((speed, i) => (speed - (pulls[i]! * passed) / GLIDE_MS) * fade);
  }

  #follow(now: number): Moment | null {
    const last = this.#samples.at(-1);
    if (!last) return null;
    const wanted = Math.min(this.#lateness + this.#interval + SPARE, LONGEST_DELAY);
    const most = (now - (this.#last?.at ?? now)) * DELAY_PACE;
    const delay = this.#delay ?? wanted;
    this.#delay = delay + Math.max(Math.min(wanted - delay, most), -most);
    const wish = now - this.#offset - this.#delay;
    const time = Math.min(wish, last.time + LONGEST_GUESS);
    const reach = Math.max(SMOOTHING, this.#interval * SMOOTHING_INTERVALS);
    const moment = fitLine(this.#samples, time, reach);
    return time < wish ? { ...moment, speeds: moment.speeds.map(() => 0) } : moment;
  }
}

/** The straight line that fits best to the samples around `time`. */
function fitLine(samples: readonly Sample[], time: number, reach: number): Moment {
  const near = samples.filter((sample) => Math.abs(sample.time - time) < reach);
  if (near.length < 2) return between(samples, time);
  const weights = near.map((sample) => 1 - Math.abs(sample.time - time) / reach);
  const sum = (of: (sample: Sample, weight: number) => number) =>
    near.reduce((total, sample, i) => total + of(sample, weights[i]!), 0);
  const total = sum((_, weight) => weight);
  const middle = sum((sample, weight) => weight * (sample.time - time)) / total;
  const spread = sum((sample, weight) => weight * (sample.time - time - middle) ** 2);
  const axes = near[0]!.values.map((_, axis) => axis);
  const speeds = axes.map((axis) =>
    spread < 1e-6
      ? 0
      : sum((one, weight) => weight * one.values[axis]! * (one.time - time - middle)) / spread,
  );
  return {
    speeds,
    values: axes.map(
      (axis) => sum((one, weight) => weight * one.values[axis]!) / total - speeds[axis]! * middle,
    ),
  };
}

function between(samples: readonly Sample[], time: number): Moment {
  const next = samples.findIndex((sample) => sample.time > time);
  if (next < 1) {
    const { values } = samples.at(next)!;
    return { values, speeds: values.map(() => 0) };
  }
  const [from, to] = [samples[next - 1]!, samples[next]!];
  const speeds = from.values.map((value, i) => (to.values[i]! - value) / (to.time - from.time));
  return {
    speeds,
    values: from.values.map((value, i) => value + speeds[i]! * (time - from.time)),
  };
}

function toValues({ position, rotation, motion }: State, last?: readonly number[]): number[] {
  // q and -q are the same rotation. Stay on the side of the last one.
  const isFlipped = last && rotation.reduce((sum, q, i) => sum + q * last[3 + i]!, 0) < 0;
  return [...position, ...rotation.map((q) => (isFlipped ? -q : q)), ...motion];
}

function toState(values: readonly number[]): State {
  const [x = 0, y = 0, z = 0, a = 0, b = 0, c = 0, d = 1, ...motion] = values;
  const size = Math.hypot(a, b, c, d) || 1;
  return { position: [x, y, z], rotation: [a / size, b / size, c / size, d / size], motion };
}
