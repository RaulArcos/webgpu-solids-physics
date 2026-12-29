// Copies every particle to its place in the order of `sortKey`. The words are copied as they are, so this works
// for both sizes of particle.

@group(0) @binding(0) var<uniform> params: SimulationParams;
// Position is the first member in both.
@group(0) @binding(1) var<storage, read> source: array<u32>;
@group(0) @binding(2) var<storage, read_write> places: array<atomic<u32>>;
@group(0) @binding(3) var<storage, read_write> sorted: array<u32>;

fn wordAt(index: u32, row: u32, word: u32) -> u32 {
  let capacity = arrayLength(&source) / (ROWS * ROW_WORDS);
  return (row * capacity + index) * ROW_WORDS + word;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.particleCount) {
    return;
  }
  let position = bitcast<vec3f>(vec3u(source[wordAt(id.x, 0u, 0u)], source[wordAt(id.x, 0u, 1u)], source[wordAt(id.x, 0u, 2u)]));
  let place = atomicAdd(&places[sortKey(position)], 1u);
  for (var row = 0u; row < ROWS; row++) {
    for (var word = 0u; word < ROW_WORDS; word++) {
      sorted[wordAt(place, row, word)] = source[wordAt(id.x, row, word)];
    }
  }
}
