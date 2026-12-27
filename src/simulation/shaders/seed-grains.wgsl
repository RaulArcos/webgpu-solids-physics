// Survey, part 5: fills ground that has just become loose with grains, already under the strain that
// carries what is above them.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<uniform> area: Land;
@group(0) @binding(2) var<uniform> materials: array<Material, MAX_MATERIALS>;
@group(0) @binding(3) var<storage, read_write> particles: array<StoredParticle>;
@group(0) @binding(4) var<storage, read_write> land: array<LandColumn>;
@group(0) @binding(5) var<storage, read_write> count: atomic<u32>;

// Share of their weight that the solids of a bed have under water.
const UNDER_WATER = 0.62;

fn randomFrom(seed: u32) -> f32 {
  var hash = seed * 747796405u + 2891336453u;
  hash = ((hash >> ((hash >> 28u) + 4u)) ^ hash) * 277803737u;
  return f32(((hash >> 22u) ^ hash) >> 8u) / 16777216.0;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let size = params.gridSize;
  if (id.x >= size.x * size.z) {
    return;
  }
  let column = cellStoredAt(vec3u(id.x % size.x, 0u, id.x / size.x)).xz;
  let index = landIndex(column);
  let state = land[index].state;
  if ((state & SEED) == 0u) {
    return;
  }
  land[index].state = state & ~SEED;
  let layers = land[index].layers;
  let height = land[index].height;
  let bed = bedOf(layers);
  let seed = column.x * 7919u + column.y * 104729u;
  let amount = u32(max((height - bed) * PARTICLES_PER_CELL + randomFrom(seed), 0.0));
  if (amount == 0u) {
    return;
  }
  let first = atomicAdd(&count, amount);
  let start = vec2f(randomFrom(seed + 1u), randomFrom(seed + 2u));
  let shear = params.stiffness * SHEAR_SHARE;
  let crust = crustOf(state);
  for (var i = 0u; i < amount; i++) {
    if (first + i >= area.capacity) {
      return;
    }
    let chance = randomFrom(seed + 3u + i);
    let depth = (f32(i) + 0.5 + 0.3 * (chance - 0.5)) * (height - bed) / f32(amount);
    let y = height - depth;
    let kind = select(soilOf(layers), topOf(layers), depth < crust);
    // Spread evenly over the column, whatever the number (Roberts, 2018).
    let across = fract(start + f32(i) * vec2f(0.7548777, 0.5698403));

    let sine = materials[kind].frictionSlope * 0.848528;
    let wet = select(0.0, clamp(area.seaLevel - y, 0.0, depth), (state & WET) != 0u);
    let pressure = (depth - wet * (1.0 - UNDER_WATER)) * -params.gravity.y;
    let sideways = pressure * (1.0 - sine);
    let trace = -(pressure + 2.0 * sideways) / (5.0 * shear);

    var grain: Particle;
    grain.position = vec3f(f32(column.x) + across.x, y, f32(column.y) + across.y);
    grain.density = 1.0;
    grain.bond = 1.0;
    grain.strain = vec3f(-sideways - shear * trace, -pressure - shear * trace, -sideways - shear * trace) /
      (2.0 * shear);
    grain.wetness = select(select(area.wetnessLow[kind % 4u], area.wetnessHigh[kind % 4u], kind >= 4u), 1.0, wet > 0.0);
    grain.kind = kind | (u32(randomFrom(seed + 77u + i) * 4095.0) << 4u);
    storeParticle(first + i, grain);
  }
}
