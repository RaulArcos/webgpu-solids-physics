/** Most passes that are measured in one frame. */
const MAX_PASSES = 32;
/** Weight of the newest frame in the average. */
const SMOOTHING = 0.1;

type TimedPass = Pick<GPURenderPassDescriptor, 'timestampWrites'>;

/**
 * Measures how long the GPU spends on each stage. Without the `timestamp-query` feature it does
 * nothing, and `results` stays empty.
 */
export class StageTimings {
  readonly #querySet: GPUQuerySet | null = null;
  readonly #resolve: GPUBuffer | null = null;
  readonly #readback: GPUBuffer | null = null;
  readonly #average = new Map<string, number>();
  #names: string[] = [];
  #reading = false;

  constructor(device: GPUDevice) {
    if (!device.features.has('timestamp-query')) return;
    const size = MAX_PASSES * 2 * 8;
    const { QUERY_RESOLVE, COPY_SRC, COPY_DST, MAP_READ } = GPUBufferUsage;
    this.#querySet = device.createQuerySet({ type: 'timestamp', count: MAX_PASSES * 2 });
    this.#resolve = device.createBuffer({ size, usage: QUERY_RESOLVE | COPY_SRC });
    this.#readback = device.createBuffer({ size, usage: MAP_READ | COPY_DST });
  }

  /** Average milliseconds per frame of each stage. */
  get results(): ReadonlyMap<string, number> {
    return this.#average;
  }

  /** Spread into the descriptor of a pass. Passes with the same name are added up. */
  pass(name: string): TimedPass {
    if (!this.#querySet || this.#reading || this.#names.length === MAX_PASSES) return {};
    const index = this.#names.push(name) - 1;
    return {
      timestampWrites: {
        querySet: this.#querySet,
        beginningOfPassWriteIndex: index * 2,
        endOfPassWriteIndex: index * 2 + 1,
      },
    };
  }

  /** Records the end of a frame. Call `finish` after submitting. */
  record(encoder: GPUCommandEncoder): void {
    if (!this.#querySet || !this.#resolve || !this.#readback) return;
    if (this.#reading || this.#names.length === 0) return;
    const count = this.#names.length * 2;
    encoder.resolveQuerySet(this.#querySet, 0, count, this.#resolve, 0);
    encoder.copyBufferToBuffer(this.#resolve, 0, this.#readback, 0, count * 8);
  }

  finish(): void {
    if (!this.#readback || this.#reading || this.#names.length === 0) return;
    this.#reading = true;
    const names = this.#names;
    this.#names = [];
    const readback = this.#readback;
    readback.mapAsync(GPUMapMode.READ).then(
      () => {
        const times = new BigInt64Array(readback.getMappedRange().slice(0));
        readback.unmap();
        this.#reading = false;
        const totals = new Map<string, number>();
        names.forEach((name, i) => {
          const milliseconds = Number(times[i * 2 + 1]! - times[i * 2]!) / 1e6;
          // Some drivers reset the clock now and then.
          if (milliseconds >= 0) totals.set(name, (totals.get(name) ?? 0) + milliseconds);
        });
        for (const [name, total] of totals) {
          const before = this.#average.get(name) ?? total;
          this.#average.set(name, before + (total - before) * SMOOTHING);
        }
      },
      // Mapping only fails when the device is destroyed, and then nobody needs the data.
      () => undefined,
    );
  }

  destroy(): void {
    this.#querySet?.destroy();
    this.#resolve?.destroy();
    this.#readback?.destroy();
  }
}
