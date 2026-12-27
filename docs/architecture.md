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
2. **`disturb-blocks.wgsl`**: colliders that move and the pointer wake what they touch.
3. As many substeps as fit in the elapsed time:
   1. **`particles-to-grid.wgsl`**: each particle adds mass, momentum and internal forces to the 27 nodes around it.
   2. **`update-grid.wgsl`**: gravity, stirring, colliders and friction with them.
   3. **`couple-water.wgsl`**, only with water: buoyancy and drag between the two grids.
   4. **`move-colliders.wgsl`**: loose solids take the momentum they were given.
   5. **`grid-to-particles.wgsl`**: particles move, and their strain is brought back to what friction and cohesion can hold.
   6. **`sleep-blocks.wgsl`**, every few substeps: decides which blocks of 4³ cells rest.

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

What wakes a block: a moving particle nearby, a collider that moves or is loose, stirring, new particles, fast water, a change of gravity, and `reset`.

## Focus

With `focus`, everything below the loose layer is a height field, the ground. The solver holds grid nodes in it still, and the renderer traces it as a surface with the texture of the material. It is worked out once, at the start.

## Water

Both engines have the same grid, substep and mass unit, and their nodes line up.

- Water in a bed is slowed by drag that depends on how packed the grains are. A full bed lets it through at `seepage`, and a few loose grains hardly slow it.
- The water solver measures its density on the grid. `couple-water.wgsl` tells it that there is less room where there are grains. This makes the level rise and keeps water from disappearing into the bed.
- A sleeping bed is a fixed, porous obstacle.
- `SolidsRenderer` draws only the grains, as an image with distances. The water engine refracts, tints and lights it.

## One image

1. **Cull**: a compute pass lists the particles that are not buried.
2. **Light map**: height from above, then shadows and sky light. Every `lightEvery` frames.
3. **Grains**: spheres with a grain texture that is fixed to each particle. Keeps depth, color and wetness.
4. **Smoothing**: melts the spheres into one surface, optionally at half resolution.
5. **Composite**: rebuilds the normal, lights the grains, and traces the ground, floor and colliders.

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
- Loose colliders pass through each other.
- `focus` does not follow the action. What starts as ground stays ground.
- There is no dust. The first optimization of the water engine, about foam, has no counterpart here except sleeping.
- With water, muddy water is not tinted, and wet grains behind other grains are not refracted.
- The outline of a heap looks beaded up close, because edges are drawn from single particles.
- The first visit to a page with water takes a while on Windows, because the shaders have to be compiled: 9 seconds on the laptop used for the table in the README. After that the browser remembers them.
