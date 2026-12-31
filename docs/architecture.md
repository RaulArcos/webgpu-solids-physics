# Architecture

The layers, units, shared structs and code style are those of webgpu-water-physics. If you know one, you know the other.

## Layers

```
element.ts          <webgpu-solids> tag
solids.ts           public API: wires everything together, owns the frame
water.ts            the same material as an extension of webgpu-water-physics
pile.ts             the starting material and the emitters. Used by both of the above
performance.ts      the optimization options, their presets and automatic resolution
├── simulation/     the physics. No DOM, no rendering
├── rendering/      draws a simulation. Only reads its buffers
├── interaction/    pointer input to camera and stirring
├── gpu/            device setup, shared struct layouts, timings
└── math/           vectors, matrices, rays, random numbers
```

`simulation/` never imports from `rendering/` or `interaction/`. `water.ts` never imports webgpu-water-physics. It describes what it needs from it in its own types.

## Units

The solver uses cells, substeps, and the mass of one particle of water. `simulation/config.ts` and `toSolverMaterial` in `material.ts` do the conversion.

## One frame

1. **Sort** (`cell-sorter.ts`), every `sortEvery` frames: a counting sort by grid cell, so that neighbours in space are neighbours in memory.
2. **`disturb-blocks.wgsl`**: colliders that move and the pointer wake what they touch, unless there are no grains in it. Without that check, every hull kept the water around it awake.
3. As many substeps as fit in the elapsed time:
   1. **`particles-to-grid.wgsl`**: each particle adds mass, momentum and internal forces to the 27 nodes around it. A workgroup first adds up its 64 particles in its own fast memory. The few that are too far from the others for that are written one by one.
   2. **`update-grid.wgsl`**: gravity, stirring, colliders and friction with them.
   3. **`couple-water.wgsl`**, only with water: buoyancy and drag between the two grids.
   4. **`move-colliders.wgsl`** and **`move-bodies.wgsl`**: loose solids and machines take the momentum they were given.
   5. **`grid-to-particles.wgsl`**: particles move, and their strain is brought back to what friction and cohesion can hold.
   6. **`sleep-blocks.wgsl`**, every few substeps: decides which blocks of 4³ cells rest.

Packed particles are stored in rows: the positions of all of them first, then all velocities, and so on (`packed-particle.wgsl`). Stages that need only one of these do not read the rest.

## The material

Each particle carries the elastic strain of the material around it. Friction limits how much shear it can hold for its pressure (Drucker-Prager, after Klár et al. 2016). Anything above that becomes flow. That one rule gives slopes, slides, craters and bearing capacity.

- **No singular value decomposition.** The strain is kept as a symmetric tensor that turns with the material. Substeps are small enough for that, and it is much cheaper.
- **The friction cone matches plane strain,** which is how slopes fail. The usual cone holds slopes that are too steep.
- **Cohesion counts in full against sliding, but barely against pulling apart.** With one limit for both, either clay slumps like sand or clumps hang in the air.
- **`bond` is the cohesion that is left.** Sliding wears it down, at the rate of `brittleness`, and pressure brings it back, at the rate of `healing`.
- **Lumps do not wobble.** The solver's ground is far softer than real ground, so clay would swing like jelly. Stress fades faster than it built up, which leaves a bend in place, and firm lumps lose part of every change of speed. Free fall, steady motion and loose grains are left alone. `springiness` brings the swing back.
- **`looseness` remembers how far grains drifted apart,** so that a pile does not grow each time it is thrown around.
- **Piles start with the strain that carries their weight** (`restingStrain`). Otherwise every scene would begin with a small drop.
- **Resting material rubs to a halt.** An elastic solid would keep trembling. `settling` stops anything that is slower than about twice `sleepSpeed`.

## Sleeping

A block is awake, on the border of an awake one, or asleep. Border particles still add their mass and forces to the grid, so the awake ones have something to stand on. Sleeping particles do nothing at all. A block falls asleep when no particle in it has moved for a while.

`active-work.ts` lists the blocks, and the groups of 64 particles, that are not asleep, and the solver runs only those. The lists are made again when a block changes state or particles are sorted or added. Particles are listed in whole groups to keep their order in memory.

What wakes a block: a moving particle nearby, a collider that moves or is loose, stirring, new particles, fast water, a change of gravity, and `reset`.

## Focus

With `focus`, everything below the loose layer is a height field, the ground. The solver holds grid nodes in it still, and the renderer traces it as a surface with the texture of the material. It is worked out once, at the start.

A `ground` of your own replaces the one that is worked out.

## Large worlds

With `world`, the grid is a window that moves over a larger map (`grid.wgsl`), as in the water engine. Cells stay where they are in memory, and what leaves on one side makes room for what enters on the other. Grains outside of the window sleep and are not in the grid. `enter-blocks.wgsl` starts the blocks that come in, and `window-edge.wgsl` handles the border. The grids of both engines start a whole number of windows apart, so the same place has the same index in both.

A vessel that carries grains has to stay where it is while it is outside, or its cargo is left behind. `Barge.hold` does that.

### Living ground

With `terrain`, `living-land.ts` keeps one `LandColumn` of 12 bytes for every column of cells of the world: height, bedrock, soil, what lies on top of it, and flags. All of it stays on the GPU. Ground is firm, or loose around the focus, where it is made of grains. Every few frames there is a survey:

1. `touch-land` notes where grains are moving and where belts press.
2. `weigh-land` and `measure-land` add up the grains of each column. Firm ground next to them counts as grains too, so nothing bulges along the edge.
3. `settle-land` writes the new heights down, if they differ by more than the unevenness of the grains, and decides what is loose from now on.
4. `remove-grains` frees the grains of ground that became firm. The next sort puts them last, and `seed-grains` takes from there to fill ground that became loose. Seeds start with the strain that carries what is above them, so nothing sinks.
5. `draw-seabed` tells the water where there is land now.

Before the window moves, there is one more survey where it was, so that nothing gets left behind. Grains in a `Hold` are never weighed or removed. Ground comes loose in whole blocks, but `land-surface.wgsl` fades from grains to surface around the focus itself, which moves evenly.

`land-surface.ts` draws all of it from the same buffer, as rings of a grid around the camera that get coarser further out. Columns that changed while they are loose are left out. There, one sees the grains and the bedrock below them.

## Machines

A `Body` is a set of colliders that move as one. `body.ts` adds up their mass and inertia. The body itself moves on the GPU, every substep, because grains push it at that pace.

- What a collider has in common with the water engine stays in `ColliderLayout`. Everything else, such as the body it belongs to, its belt and its load, is in a second buffer, `AttachmentLayout`.
- Parts that are moved by hand, such as an arm, glide to their new place over the substeps of a frame.
- The ground below the loose layer is not made of particles, so `move-bodies.wgsl` solves contacts with it.
- Each body has its own workgroup there. When one of them moved all bodies in turn, six machines took five times as long as two.
- A body keeps the grains around it awake even when it stands still, because sleeping grains push on nothing and it would fall. A `parked` one has no mass on the GPU and nothing measures its load, so its grains can sleep. `demos/offroad/parking.ts` parks machines that nobody uses.
- A `guided` one follows its goal instead of the forces. The goal moves evenly during a frame and the body catches up with it, so late or uneven frames do not make it jerk through the ground.
- A part with `digs` stands on the firm ground and not on the loose layer, and feels only a share of what pushes it up. With all of it a blade skates over the ground, and with none a loader dives in nose first.
- `take-reaction.wgsl` reads the momentum that grid nodes gave to each collider. The average over 50 ms goes back to the page as `load`. Grains near a measured collider stay awake, because sleeping ones push on nothing.
- **Walls need two grid cells.** A node inside a solid is pushed out through the nearest face. In a thin wall that can be the wrong one, and then nothing holds the grains. The `bucket` shape knows its inside, so it gets by with one and a half.
- **Soil carries wheels by formula, not by grains.** The solver's grains are softer than real ones, and everything heavy used to sink into them. `footing.ts` keeps the height, the material and the wetness of the soil for every column near a machine, and `stand-on-soil.wgsl` works out what it bears: more where it sticks together, deeper down, and below wide tracks (Terzaghi). Below that load a wheel stands, above it it sinks. Sideways it holds up to Coulomb's limit, so wheels spin and slide. The grains still get pushed, which makes the tracks and the piles.
- Wheels and tracks touch the soil in up to 96 points per body. What they push is kept from one substep to the next, and then a few rounds are enough. All invocations of the workgroup look for these points together. Solving them is work for one, as each depends on those before, so they lie in workgroup memory meanwhile. In a storage buffer, and with one invocation for everything, it took three times as long. As private memory the shader took a minute to compile.
- A wheel in soft soil next to a road is a little below the road. `roadNormal` in `move-bodies.wgsl` lets it roll over that edge. As a wall it stopped trucks, and as a ramp it threw them into the air.
- **Wheels on springs are masses of their own** (`roll-on-wheels.wgsl`). Each one slides up and down on the machine and turns freely. The engine and the brakes turn the wheel, the ground acts on the wheel, and the spring carries the machine. Diving, leaning, jumping, spinning and locking all follow from that. Springs, brakes and ground are solved in turns within a substep, or stiff springs would shake. A wheel that turns faster also turns the machine the other way (`releaseWheels`), so in the air the throttle lifts the nose and the brakes lower it.
- **Lugs hold on to the soil between them** (`biteOf` in `stand-on-soil.wgsl`). They have to push it away like a wall that is pressed into the ground, so they pull more the deeper they are in, the heavier the machine is and the more the soil sticks together. The grains only show what they dig out: at this size the lugs are thinner than a cell.
- **The water feels each wheel of the machine that somebody drives** (`demos/offroad/hulks.ts`), as a box that turns with it. Its corners scoop the water up.
- A tyre slips a little before it slides (`creepOf`). Without that, four wheels that are turned all the way lock each other and the machine cannot start.
- `demos/vehicles/drivetrain.ts` is the driver's side of it: it turns the pedal into newtons for each axle. How fast the machine then goes is up to the ground.
- `demos/vehicles/steering.ts` turns the wheels on each axle, further on the inside of a bend. At speed the driver steers as far as the tyres hold and a little more, since they have to slip to hold. Once the tail slides, the wheels turn back into it by themselves. Tracks and the roller run one side faster instead. The driver also feels when the front tyres plough straight on (`feltBend`), and turns them back until they hold again.
- Hydraulics are up to the page. `demos/excavator/excavator.ts` works out the torque at each hinge from `load`, and slows the joint down as it nears the limit.

## Water

Both engines have the same grid, substep and mass unit, and their nodes line up.

- Water in a bed is slowed by drag that depends on how packed the grains are. A full bed lets it through at `seepage`, and a few loose grains hardly slow it.
- The water solver measures its density on the grid. `couple-water.wgsl` tells it that there is less room where there are grains. This makes the level rise and keeps water from disappearing into the bed.
- A sleeping bed is a fixed, porous obstacle.
- The grains can take several substeps in one of the water. `borrow-colliders.wgsl` copies the water's colliders before each of them and moves them along in between. A `hollow` box becomes a container there, which only the grains know.
- What the grains do to those colliders is added up and handed back, and also read back for `loadOn`.
- Shaders of the layer compile while the water waits for `ready`.
- `SolidsRenderer` draws only the grains, as an image with distances. The water engine refracts, tints and lights it.

## One image

1. **Cull**: a compute pass lists the particles that are not buried.
2. **Light map**: height from above, then shadows and sky light. Every `lightEvery` frames.
3. **Grains**: finds the particle in front at each pixel, and its depth. Edges are frayed, and loose particles are drawn as a few broken grains. Close to the camera, those in the air are drawn as 8 smaller ones each (`pieces.wgsl`), which start out in one place and spread as the camera comes closer, so nothing pops up.
4. **Smoothing**: melts the spheres into one surface, optionally at half resolution. A wide round that skips pixels, then a fine one that hides the skipping.
5. **Models**, if there are any: triangles with their own depth, and a shadow map.
6. **Composite**: rebuilds the normal, adds the pattern of the material (`grain-look.wgsl`), lights the grains, and traces the ground, floor and colliders, and picks whatever is in front.

## Where to add things

| To add             | Change                                                                                |
| ------------------ | ------------------------------------------------------------------------------------- |
| A material         | `MATERIALS` in `material.ts`                                                          |
| A material setting | `MaterialOptions`, `toSolverMaterial`, `MaterialLayout`, then the shader that uses it |
| An optimization    | `PerformanceOptions` and its presets. Keep it possible to turn off                    |
| A collider shape   | As in webgpu-water-physics. Keep `ColliderLayout` the same in both                    |
| A demo             | A folder in `demos/` with an `index.html`. It is picked up automatically              |

## Known limits

- One grain on screen is not one grain in the solver. A particle stands for a clump about half a grid cell wide, and layers thinner than two cells are unreliable. That also limits how fine a channel water can cut.
- Material is slightly springy, because real stiffness would need far smaller steps.
- The layer takes 40 colliders of its own, and leaves out any more. It borrows up to 24 from the water.
- Living ground has one height per column, so there are no caves or overhangs once it is firm again. It also forgets how wet each grain was.
- Floating solids do not feel the bottom of the sea. `demos/coast/barge.ts` adds that itself.
- The water feels a barge as a plain box, which would dig its bow in at speed. The slope below the bow of a real one is a tilted fin, `bowArea` in `demos/coast/machinery.ts`. It only lifts when water runs against it.
- Ships are driven only by the propellers, rudders and keels of the water engine, see `demos/coast/machinery.ts`. No code sets their speed or turn. What keeps them on the water in a hard turn is weight: a deep draught, `low` ballast, and bilge keels that have to push water up and down before the boat can roll or jump. In a sea of 2.3 m, waves run at less than 5 m/s, and a wide hull like the container ship cannot get past its own bow wave. More thrust does not change that.
- All vessels together may have 96 propellers and fins.
- Loose colliders and bodies pass through each other. The excavator checks its own arm against the skip.
- Moving an arm does not push the machine back, only what the arm touches does.
- Whatever is not a track sinks in too far under a heavy load, because the solver's ground is softer than real ground. `firmness` helps, but costs steps.
- The roller, the bulldozer and the excavator have no springs. Their belts run at a given speed, whatever the engine would manage.
- `focus` does not follow the action. What starts as ground stays ground.
- There is no dust. The first optimization of the water engine, about foam, has no counterpart here except sleeping.
- With water, muddy water is not tinted, and wet grains behind other grains are not refracted.
- The outline of a heap is still a little bumpy up close, because edges are drawn from single particles.
- The pattern stays in place under resting material and moves along with moving material. It blends between the two as material starts or stops.
- The first visit to a page with water takes a while on Windows, because the shaders have to be compiled: 5 to 6 seconds for `demos/coast` on the laptop used for the table in the README. After that the browser remembers them. `gpu/pipeline.ts` compiles them side by side. Calling a long function in several places of a shader makes it much worse, because compilers paste it in every time.
- `load` and positions of solids reach the page a few frames late. `poseOf` makes up for that by going on with the last known motion, so it is only wrong by what has hit the machine since. Springs that use them, like the moorings in `demos/coast/barge.ts`, have to get softer when frames take long.

## Levels

`demos/offroad/stage.ts` shows a `Level`: the ground, the soils, the places and what is parked where. `course.ts` next to it is the off-road course. A new one needs no more than such a file and a page that opens it. Its wooden ramps (`ramps.ts`) are part of the ground, with a mesh of the same shape on top, so nothing can go below them. `seats.ts` has the place on each vehicle that the on-board camera looks from.

## Playing with others

Every browser simulates the water and soil around its own vehicle. That is far too much to send, so only the vehicles are shared, in `demos/offroad/online` and `demos/offroad/crew.ts`:

- Each vehicle has one owner: its driver, or whoever has been in the room longest if nobody drives it. The owner simulates it without any delay and sends where it is. For everyone else it is `guided`, or a solid without density if it is a boat, and it pushes their own soil and water.
- `relay.ts` decides who has which seat and who owns what, and passes on only the poses of owners. It never simulates anything.
- `track.ts` shows the others a moment in the past, as short as the connection allows. It fits a line through the poses around that moment, and glides over what it could not foresee.
- A ship that somebody adds is put there for the others with the first pose of it.
- After "Start again" the `era` goes up, so poses from before are dropped.

So splashes and grains differ between people, and what was dug before somebody came in is not there for them.
