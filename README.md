# webgpu-solids-physics

Sand, dirt, gravel, clay, mud and snow for the browser. MLS-MPM on WebGPU compute shaders, written in TypeScript. Works alone or in the same tank as [webgpu-water-physics](https://github.com/RaulArcos/webgpu-water-physics).

<p>
  <img src="docs/images/dunes.gif" width="49%" alt="A buggy slides across dunes, cuts tracks into the grass and dives into a lake">
  <img src="docs/images/bulldozer.gif" width="49%" alt="A bulldozer pushes up a heap of sand with its blade">
  <img src="docs/images/excavator.gif" width="49%" alt="An excavator digs up gravel and empties its bucket into a dump truck">
  <img src="docs/images/shore.gif" width="49%" alt="A dump truck drives through shallow water and up the beach, leaving a wake and tracks in the sand">
</p>

**[Try it now](https://raularcos.github.io/solids-demos/)**: all the demos, running in your browser.

Everything moves by simulation, nothing is animated. The water is from webgpu-water-physics. The upper two are the world of the `offroad` demo, rendered frame by frame with more particles than it starts with. The digging is shown at twice the speed.

No runtime dependencies, about 55 kB gzipped.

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

### Machines

Give several colliders the same `body` and they move as one, with the weight and balance that their densities add up to. Colliders can be boxes, spheres, tracks with a running `belt`, or an open `bucket`. A `Model` draws your own triangles in their place, and `load` tells you what the material does to a part. Set `body.parked` while nobody uses a machine: it stays where it is and the ground below it can fall asleep, which saves a lot of work. With `body.guided` it goes exactly where you put it in every frame and shoves the ground aside, for machines that are moved by another player.

```ts
const body = { position: [0, 1, 0] };
const track = { shape: 'track', body, size: [3.9, 0.84, 0.9], density: 850, belt: 1 };
const left = { ...track, position: [0, 0.4, -1.2] };
const right = { ...track, position: [0, 0.4, 1.2] };
solids.colliders.push(left, right);

right.belt = -1; // Turns on the spot.
```

The `position` and `motion` of a body come back from the GPU a few frames late. For a camera that follows a machine, ask `solids.poseOf(body)` where it is in the next picture, or `layer.poseOf(body, water.pictureTime)` together with water. `camera.eye` looks out of a seat.

[`demos/excavator`](demos/excavator) is a digger you can drive, with hydraulics that give way when the ground is too hard, and a skip that weighs what you load. A tank holds 64 colliders and 8 bodies, or 40 colliders together with water.

Tracks stand on the soil as real ones do: wide ones on firm sand sink in a few centimetres, narrow ones get stuck in mud. How much a soil bears follows from its `friction` and `cohesion`. For wheels, say where the axles are and which way they point:

```ts
const wheels = { ...track, axles: [-1.3, 1.3], steering: [0, 0.4] }; // metres and radians
```

Add `lugs: { height: 0.07, gap: 0.22 }` for an off-road tread, which holds much better in mud and loose ground. `grip` is how much more than bare ground the surface holds, such as 1.6 for soft racing tyres.

With a `suspension` each wheel gets a spring and turns by itself. You then give forces and not a speed, and read back what the wheels do:

```js
const left = {
  ...wheels,
  position: [0, 0.4, -0.9],
  // N on each wheel at rest, then metres, a share of critical damping, and kg.
  suspension: {
    load: [2700, 2700],
    sag: 0.12,
    droop: 0.12,
    bump: 0.2,
    damping: 0.4,
    wheelMass: 28,
  },
};
left.engine = { force: [2900, 1800], power: 45_000, topSpeed: 20 }; // N at each rim, W, m/s
left.brakes = [0, 0]; // N
left.wheels; // [{ rise, speed }, …] in metres and m/s, for drawing them
```

The grid makes thin blades and teeth thicker than they are, so they would skate over the ground. `digs`, from 0 to 1, lets a part cut in: the higher it is, the less the ground below holds it up.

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

`seepage` sets how fast water sinks in, and `erosionSpeed` how fast it has to be to wake resting grains. The water decides the tank, detail and gravity.

The grains also feel the colliders of the water. A few options say who feels what:

- `colliders` and `models` of the layer are only there for the grains. This is where machines go.
- `waterOnly: true` on a collider of the water hides it from the grains, and `visible: false` from the picture. A model can take its place.
- `hollow: true` on a box of the water lets grains lie in it, such as the hold of a barge.
- `layer.loadOn(collider)` is how hard the grains push on a collider of the water. The weight of a cargo is `-force[1]`.

[`demos/coast`](demos/coast) uses all of it: a beach, a harbour, an excavator that can load a barge, and a ditch that lets the sea in. `npm run build:coast` builds it as a page of its own.

#### Large worlds

In an `endless` sea with a `seabed`, the land can be much larger than what is simulated. Set the size of the map with `world`. Material moves only in the `detailArea` of the water, which you can put anywhere, and stays as it was left everywhere else.

- `ground` is solid ground that nothing can dig into, and `area` limits a fill to one place. Together they put soil just where people can dig.
- `still: true` on a model that never moves draws its shadow once, and `grain` in a mesh gives land the texture of sand or grass.

#### Ground that can be dug everywhere

With `terrain` instead of `ground` and `fill`, all of the land is loose, however large it is. You only describe it:

```ts
const layer = createSolidsLayer({
  world: { width: 440, depth: 400 },
  materials: { grass: { base: 'dirt', color: '#76853f' }, asphalt: { base: 'gravel' } },
  terrain: {
    at: (x, z) => ({
      height: 2.5,
      bed: 0.6,
      material: 'dirt',
      cover: 'grass',
      toPavement: Math.abs(z) - 4,
    }),
    seaLevel: 1.7,
    depth: 1.9,
    pavement: 'asphalt',
    edgeLine: 0.14,
  },
});
```

- The ground is a surface that turns into grains around `layer.focus`, up to `reach` metres to each side, and back into a surface behind it. What was dug, dumped or driven over stays that way. Over `blend` metres along that edge, the surface sinks below the grains bit by bit, so that one does not see it follow. 0 turns that off.
- The sea flows into what is dug next to it. `isDry` marks hollows that lie below the sea without being part of it.
- `holds` are rooms that belong to a machine, such as the bed of a truck. What is in them does not become part of the ground.
- `particleCount` is the number of grains right now. `ground`, `fill` and `emitters` do nothing.

[`demos/offroad`](demos/offroad) is an island of it, 420 × 380 m with the sea around it, and a course to race on. A wide inlet, a lake and a river lead boats all the way through. On land there is a road, a dirt track over a hill, two fords, jumps, humps, rocks, mud and dunes. A long wooden ramp leads over the river, and there is a halfpipe. There are sixteen machines to drive. The land has an excavator, a dump truck, a bulldozer, a wheel loader, a road roller, a dune buggy that does 100 km/h, and a racing buggy that does 165 with tyres that stick and a floor that sucks it down. The water has a cargo barge, a 20 m hopper barge, a dinghy, a workboat, a racing catamaran that does 100 km/h, a fireboat with a water cannon that pushes it back, a freighter, a 27 m container ship and a 36 m frigate. `npm run build:offroad` builds it as a page of its own.

"Play with others" gives you a link. Everyone with the same `?room=` in the address is on the same island, up to 12 people. Each vehicle has one driver at a time, and the rest watch. `npm run dev` includes the small WebSocket relay that this needs. To put it online:

```sh
npm run build:relay                                   # one file for the server: dist-relay/relay.mjs
PORT=5197 ORIGINS=https://example.com node relay.mjs  # there, with Node 20 or newer
VITE_RELAY_URL=wss://relay.example.com npm run build:offroad
```

The relay speaks plain `ws://`, so put it behind something that adds TLS. It listens at `/relay`, also with a folder of the proxy in front, such as `/offroad/relay`. It has no accounts: anyone who knows the name of a room can come in. A built page that is opened from `localhost` looks for the relay at port 5197 there. Without one, everything works for one person.

This needs a version of webgpu-water-physics with the `extensions` option, and `seabed` for large worlds.

## Performance

Every optimization is its own option, so you decide what to trade. Start from a preset and change what you like.

```ts
createSolids(canvas, {
  performance: { preset: 'fast', halfSurface: false, autoResolution: { targetFps: 30 } },
});
```

| Option           | `quality` | `balanced` | `fast` | What it does                                                           |
| ---------------- | --------- | ---------- | ------ | ---------------------------------------------------------------------- |
| `sleep`          | on        | on         | on     | Material at rest costs nothing until something disturbs it             |
| `sleepSpeed`     | 0.01      | 0.02       | 0.03   | Speed in m/s that counts as resting                                    |
| `activeLists`    | on        | on         | on     | The solver does not even look at sleeping material. Needs `sleep`      |
| `sortEvery`      | 12        | 12         | 12     | Frames between sorting particles in memory. 0 for never                |
| `packParticles`  | on        | on         | on     | 80 bytes per particle instead of 112                                   |
| `cullHidden`     | on        | on         | on     | Skips drawing buried particles                                         |
| `largestGrain`   | 12        | 12         | 12     | Pixels from which a loose particle close by is drawn as 8. 0 for never |
| `stepHeight`     | `tank`    | `fill`     | `fill` | Longer steps when the pile is lower than the tank                      |
| `stepMargin`     | 0.5       | 0.5        | 0.65   | Longer steps, closer to the limit of what is stable                    |
| `firmness`       | 1         | 1          | 1      | How little the ground gives under heavy loads. 4 takes twice the steps |
| `smoothMotion`   | on        | on         | on     | Moves particles between steps when drawing                             |
| `halfSurface`    | off       | off        | on     | Smooths the surface at half resolution                                 |
| `lightEvery`     | 1         | 2          | 3      | Frames between shadow updates                                          |
| `autoResolution` | off       | off        | on     | Lowers the resolution when frames take too long                        |
| `focus`          | off       | off        | off    | Uses particles only near the surface or a place. The rest cannot move  |
| `timings`        | off       | off        | off    | Measures GPU time per stage. Read `solids.timings`                     |

In a tank of water, `autoResolution` and `timings` do nothing. The grains take the same steps as the water unless you set `firmness`, and `stepHeight` only counts then.

GPU milliseconds per frame for 299,000 particles on an RTX 5060 laptop GPU, at 1176 × 645 (one run each; the numbers while sliding vary by about 20%):

| Setting                     | Solver, sliding | Solver, at rest | Whole frame, at rest |
| --------------------------- | --------------- | --------------- | -------------------- |
| `quality`                   | 4.8             | 0.08            | 1.9                  |
| `quality`, no `activeLists` | 5.1             | 0.37            | 2.1                  |
| `quality`, no `sleep`       | 5.8             | 7.3             | 9.3                  |
| `quality`, no `sortEvery`   | 15.0            | 0.08            | 1.7                  |
| `balanced`                  | 3.3             | 0.07            | 1.9                  |
| `fast`                      | 3.5             | 0.05            | 1.8                  |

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

## Credits

The methods behind it come from these papers:

- The solver, MLS-MPM: [A Moving Least Squares Material Point Method with Displacement Discontinuity and Two-Way Rigid Body Coupling](https://doi.org/10.1145/3197517.3201293), Hu et al., 2018.
- How particles carry their local motion: [The Affine Particle-In-Cell Method](https://doi.org/10.1145/2766996), Jiang et al., 2015.
- Friction between grains: [Drucker-Prager Elastoplasticity for Sand Animation](https://doi.org/10.1145/2897824.2925906), Klár et al., 2016. The strain is tracked in a simpler way here, see [docs/architecture.md](docs/architecture.md).
- Grains and water in the same place: [Multi-species simulation of porous sand and water mixtures](https://doi.org/10.1145/3072959.3073651), Tampubolon et al., 2017.
- Smoothing the grains into one surface: [A Narrow-Range Filter for Screen-Space Fluid Rendering](https://doi.org/10.1145/3203201), Truong and Yuksel, 2018.

How much weight the soil bears under wheels and tracks follows the classic formulas of Terzaghi, Prandtl and Vesic.

## License

[MIT](LICENSE)
