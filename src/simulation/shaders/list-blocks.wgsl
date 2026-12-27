// Lists the blocks of the grid that anything can happen in. Around them is one more layer, which
// collects what the outermost particles add.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> blockStates: array<u32>;
@group(0) @binding(2) var<storage, read_write> list: array<u32>;
@group(0) @binding(3) var<storage, read_write> work: ActiveWork;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let count = vec3i(params.blockCount);
  if (id.x >= arrayLength(&blockStates)) {
    return;
  }
  let index = i32(id.x);
  let block = vec3i(index % count.x, (index / count.x) % count.y, index / (count.x * count.y));
  for (var i = 0; i < 27; i++) {
    var other = block + vec3i(i % 3, (i / 3) % 3, i / 9) - 1;
    if (params.isLooped == 1) {
      other.x = (other.x + count.x) % count.x;
    }
    if (WINDOWED) {
      // Those on the other side of the window sleep, so it does not matter that they are far away.
      other = vec3i((other.x + count.x) % count.x, other.y, (other.z + count.z) % count.z);
    }
    if (any(other < vec3i(0)) || any(other >= count)) {
      continue;
    }
    if (blockStates[blockIndex(vec3u(other))] != ASLEEP) {
      list[atomicAdd(&work.blocks, 1u)] = id.x;
      return;
    }
  }
}
