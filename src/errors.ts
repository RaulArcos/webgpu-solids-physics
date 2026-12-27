export type SolidsErrorCode =
  /** The browser or GPU has no usable WebGPU support. */
  | 'unsupported'
  /** An option has a value the engine cannot work with. */
  | 'invalid-option'
  /** The GPU driver refused a shader or a command. The message says which one. */
  | 'gpu-error'
  /** The GPU device went away while running. Create a new instance to recover. */
  | 'device-lost';

export class SolidsError extends Error {
  override readonly name = 'SolidsError';

  constructor(
    readonly code: SolidsErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
