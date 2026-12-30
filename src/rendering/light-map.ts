import type { StageTimings } from '../gpu/timings';
import type { GranularSimulation } from '../simulation/granular-simulation';
import { particleWgsl } from '../simulation/layouts';
import { FrameLayout } from './layouts';
import {
  bindResources,
  type RenderPipeline,
  createPassPipeline,
  drawPass,
  TextureSet,
  type DrawOptions,
} from './pipelines';
import blurHeightWgsl from './shaders/blur-height.wgsl?raw';
import fullscreenWgsl from './shaders/fullscreen.wgsl?raw';
import groundWgsl from './shaders/ground.wgsl?raw';
import lightMapWgsl from './shaders/light-map.wgsl?raw';
import sunWgsl from './shaders/sun.wgsl?raw';
import piecesWgsl from './shaders/pieces.wgsl?raw';
import surfaceHeightWgsl from './shaders/surface-height.wgsl?raw';
import type { VisibleParticles } from './visible-particles';

const PIXELS_PER_CELL = 2;
const HEIGHT_FORMAT = 'r32float';
const DEPTH_FORMAT = 'depth32float';
const OUTPUT_FORMAT = 'rgba16float';

/** Shadows and ambient light of the pile on itself, seen from above. */
export class LightMap {
  readonly output: GPUTextureView;
  readonly #textures: TextureSet;
  readonly #draws: DrawOptions[];

  constructor(simulation: GranularSimulation, visible: VisibleParticles, frameBuffer: GPUBuffer) {
    const { device, config } = simulation;
    this.#textures = new TextureSet(
      device,
      config.gridSize[0] * PIXELS_PER_CELL,
      config.gridSize[2] * PIXELS_PER_CELL,
    );
    const height = this.#textures.createView('height', HEIGHT_FORMAT);
    const scratch = this.#textures.createView('height scratch', HEIGHT_FORMAT);
    const depth = this.#textures.createView('height depth', DEPTH_FORMAT);
    this.output = this.#textures.createView('light map', OUTPUT_FORMAT);

    const heightPipeline = createPassPipeline(device, {
      label: 'height',
      code: [FrameLayout.wgsl, particleWgsl(simulation.packed), piecesWgsl, surfaceHeightWgsl],
      geometry: 'quads',
      targets: [{ format: HEIGHT_FORMAT }],
      depthFormat: DEPTH_FORMAT,
    });
    const blurPipeline = (directionX: number, directionY: number) =>
      createPassPipeline(device, {
        label: 'blur height',
        code: [FrameLayout.wgsl, fullscreenWgsl, groundWgsl, blurHeightWgsl],
        geometry: 'fullscreen',
        targets: [{ format: HEIGHT_FORMAT }],
        constants: { directionX, directionY },
      });
    const lightPipeline = createPassPipeline(device, {
      label: 'light map',
      code: [FrameLayout.wgsl, sunWgsl, fullscreenWgsl, lightMapWgsl],
      geometry: 'fullscreen',
      targets: [{ format: OUTPUT_FORMAT }],
    });

    const frame = { buffer: frameBuffer };
    const ground = { buffer: simulation.land?.cover ?? simulation.groundBuffer };
    const fullscreen = (
      pipeline: RenderPipeline,
      inputs: GPUBindingResource[],
      target: GPUTextureView,
    ): DrawOptions => ({
      pipeline,
      bindings: bindResources(device, pipeline, inputs),
      targets: [target],
    });
    this.#draws = [
      {
        pipeline: heightPipeline,
        bindings: bindResources(device, heightPipeline, [
          frame,
          { buffer: simulation.particleBuffer },
          { buffer: visible.list },
        ]),
        targets: [height],
        depth,
        quads: visible.draw,
      },
      fullscreen(blurPipeline(1, 0), [frame, height, ground], scratch),
      fullscreen(blurPipeline(0, 1), [frame, scratch, ground], height),
      fullscreen(lightPipeline, [frame, height], this.output),
    ];
  }

  render(encoder: GPUCommandEncoder, timings?: StageTimings): void {
    for (const draw of this.#draws) drawPass(encoder, { ...draw, timing: timings?.pass('light') });
  }

  destroy(): void {
    this.#textures.destroy();
  }
}
