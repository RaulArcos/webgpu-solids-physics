# webgpu-solids-physics

Sand, dirt, gravel, clay, mud and snow for the browser. MLS-MPM on WebGPU compute shaders, written in TypeScript. Works alone or in the same tank as [webgpu-water-physics](https://github.com/RaulArcos/webgpu-water-physics).

No runtime dependencies, about 44 kB gzipped.

## Use it

It is not on npm yet. For now, clone the repo, run `npm install && npm run build`, and install it from the folder.

### As an HTML tag

```html
<script type="module">
  import 'webgpu-solids-physics/element';
</script>

<webgpu-solids fill="0.4" material="dirt">
  <p>Shown when WebGPU is not available.</p>
</webgpu-solids>
```

| Attribute                                 | Default       |                                             |
| ----------------------------------------- | ------------- | ------------------------------------------- |
| `tank-width`, `tank-height`, `tank-depth` | `2`, `1`, `1` | Metres                                      |
| `fill`                                    | `0.3`         | How full the tank starts, 0 to 1            |
| `material`                                | `sand`        | One of the materials below                  |
| `quality`                                 | `medium`      | `low`, `medium`, `high` or `ultra`          |
| `particles`                               |               | Starting particle count. Replaces `quality` |
| `performance`                             | `balanced`    | `quality`, `balanced` or `fast`             |
| `floor-color`, `background`               |               | Hex colors. `floor-color="none"` hides it   |
| `interactive`                             | `true`        | `false` turns off dragging                  |

Attributes are read once, when the element is added to the page.

### From JavaScript

```ts
import { createSolids } from 'webgpu-solids-physics';

const solids = await createSolids(document.querySelector('canvas')!, {
  tank: { width: 3, height: 1, depth: 1 },
  fill: [
    { material: 'clay', height: 0.1 },
    // A landscape, on top of the clay.
    { material: 'dirt', base: 0.1, height: (x, z) => 0.3 + 0.1 * Math.sin(x * 3) },
  ],
  colliders: [{ shape: 'sphere', position: [0, 0.8, 0], radius: 0.1, density: 7800 }],
});
```

Give the canvas a size in CSS. Lengths are in metres, Y is up, and the origin is the centre of the tank floor. Colliders, emitters, camera, `onFrame`, `play()`, `pause()`, `reset()` and `destroy()` work as they do in webgpu-water-physics.

All options are documented in [`src/solids.ts`](src/solids.ts) and [`src/pile.ts`](src/pile.ts).

### Materials

| Name       | What it does                                   |
| ---------- | ---------------------------------------------- |
| `sand`     | Runs freely and settles into slopes            |
| `dampSand` | Holds small cliffs that crumble when disturbed |
| `gravel`   | Heavy, coarse, with steeper slopes than sand   |
| `dirt`     | Clumps a little                                |
| `clay`     | Stands as a bank, and bends before it breaks   |
| `mud`      | Flows out until it is almost flat              |
| `snow`     | Light, stands as a bank and breaks into pieces |

Change one, or describe your own. Up to 8 can be in one tank.

```ts
createSolids(canvas, {
  materials: { ash: { base: 'snow', density: 600, cohesion: 20, color: '#6b6b6b' } },
  material: 'ash',
});
```

### With water

```ts
import { createWater } from 'webgpu-water-physics';
import { createSolidsLayer } from 'webgpu-solids-physics/water';

const layer = createSolidsLayer({
  fill: [{ material: 'sand', height: (x) => 0.1 + 0.2 * Math.max(x, 0) }],
});
const water = await createWater(canvas, { fill: 0.25, extensions: [layer] });
```

Both use one grid, so they push each other everywhere they meet. Grains sink and lift the water level. Water soaks into the bed, darkens it, makes it stick or lose its hold, and carries it away where it runs fast. Floating and sinking colliders feel both.

`seepage` sets how fast water sinks in, and `erosionSpeed` how fast it has to be to wake resting grains. The water decides the tank, detail, gravity and colliders.

This needs a version of webgpu-water-physics with the `extensions` option.

## Performance

Every optimization is its own option, so you decide what to trade. Start from a preset and change what you like.

```ts
createSolids(canvas, {
  performance: { preset: 'fast', halfSurface: false, autoResolution: { targetFps: 30 } },
});
```

| Option           | `quality` | `balanced` | `fast` | What it does                                                          |
| ---------------- | --------- | ---------- | ------ | --------------------------------------------------------------------- |
| `sleep`          | on        | on         | on     | Material at rest costs nothing until something disturbs it            |
| `sleepSpeed`     | 0.01      | 0.02       | 0.03   | Speed in m/s that counts as resting                                   |
| `sortEvery`      | 12        | 12         | 12     | Frames between sorting particles in memory. 0 for never               |
| `packParticles`  | on        | on         | on     | 80 bytes per particle instead of 112                                  |
| `cullHidden`     | on        | on         | on     | Skips drawing buried particles                                        |
| `stepHeight`     | `tank`    | `fill`     | `fill` | Longer steps when the pile is lower than the tank                     |
| `stepMargin`     | 0.5       | 0.5        | 0.65   | Longer steps, closer to the limit of what is stable                   |
| `smoothMotion`   | on        | on         | on     | Moves particles between steps when drawing                            |
| `halfSurface`    | off       | off        | on     | Smooths the surface at half resolution                                |
| `lightEvery`     | 1         | 2          | 3      | Frames between shadow updates                                         |
| `autoResolution` | off       | off        | on     | Lowers the resolution when frames take too long                       |
| `focus`          | off       | off        | off    | Uses particles only near the surface or a place. The rest cannot move |
| `timings`        | off       | off        | off    | Measures GPU time per stage. Read `solids.timings`                    |

In a tank of water, `stepHeight`, `autoResolution` and `timings` do nothing, because the water sets the pace.

GPU milliseconds per frame for 299,000 particles on an RTX 5060 laptop GPU, at 1176 × 645 (one run each; the numbers while sliding vary by about 20%):

| Setting                   | Solver, sliding | Solver, at rest | Whole frame, at rest |
| ------------------------- | --------------- | --------------- | -------------------- |
| `quality`                 | 10.1            | 0.7             | 2.7                  |
| `quality`, no `sleep`     | 8.2             | 9.6             | 11.9                 |
| `quality`, no `sortEvery` | 12.2            | 0.7             | 2.4                  |
| `balanced`                | 8.5             | 0.5             | 2.5                  |
| `fast`                    | 4.6             | 0.4             | 2.2                  |

If a GPU cannot keep up, the material moves in slow motion instead of freezing the page. On laptops with two GPUs, the browser decides which one runs the page. In Windows you can change that under Settings > System > Display > Graphics.

Needs a browser with WebGPU, on HTTPS or localhost.

## Work on it

```sh
npm install
npm run dev        # demos at http://localhost:5299
npm test           # unit tests, plus physics tests on your GPU
npm run lint
npm run typecheck
```

The demos and tests with water use a build of webgpu-water-physics in `vendor/`.

[docs/architecture.md](docs/architecture.md) explains how it works and where to add things.

## License

[MIT](LICENSE)
