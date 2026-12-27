// Copies every particle to its place in the order of `sortKey`. The words are copied as they are, so this works
// for both sizes of particle.

@group(0) @binding(0) var<uniform> params: SimulationParams;
// Position is the first member in both.
@group(0) @binding(1) var<storage, read> source: array<u32>;
@group(0) @binding(2) var<storage, read_write> places: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> sorted: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.particleCount) {
    return;
  }
  let first = id.x * PARTICLE_WORDS;
  let position = bitcast<vec3f>(vec3u(source[first], source[first + 1u], source[first + 2u]));
  let place = atomicAdd(&places[sortKey(cellAt(position))], 1u) * PARTICLE_WORDS;
  for (var word = 0u; word < PARTICLE_WORDS; word++) {
    sorted[place + word] = source[first + word];
  }
}
