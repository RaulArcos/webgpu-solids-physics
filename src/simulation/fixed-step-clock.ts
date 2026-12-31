/** Converts irregular frame times into a whole number of fixed substeps. */
export class FixedStepClock {
  #remainder = 0;

  /**
   * `maxFrameSeconds` is the most time simulated in one frame. Without a tight limit, a GPU that is
   * slightly too slow gets longer frames, which ask for more substeps, which make the frames longer
   * still. This way the material just moves a little slower.
   */
  constructor(
    readonly timeStep: number,
    readonly maxFrameSeconds: number,
  ) {}

  /** Share of the next substep that has already passed, 0 to 1. */
  get progress(): number {
    return Math.min(this.#remainder / this.timeStep, 1);
  }

  /** Seconds after the last substep that a frame of this length ends at. */
  due(elapsed: number): number {
    return Math.min(Math.max(elapsed, 0), this.maxFrameSeconds) + this.#remainder;
  }

  advance(elapsed: number): number {
    const available = this.due(elapsed);
    const steps = Math.floor(available / this.timeStep);
    this.#remainder = available - steps * this.timeStep;
    return steps;
  }
}
