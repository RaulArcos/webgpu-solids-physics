// Lists the particles worth drawing. Those with full cells all around them cannot be seen.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> particles: array<StoredParticle>;
@group(0) @binding(2) var<storage, read> counts: array<u32>;
@group(0) @binding(3) var<storage, read> ground: array<vec2f>;
@group(0) @binding(4) var<storage, read_write> visible: array<u32>;
// Arguments of an indirect draw. The second one is the number of instances.
@group(0) @binding(5) var<storage, read_write> draw: array<atomic<u32>, 4>;

override hidesBuried: bool = true;

// Fewer than this and there may be a hole to look through.
const FULL_CELL = 3u;

fn isFull(cell: vec3i) -> bool {
  // Nobody looks up through the floor, but the sides of the tank are glass.
  if (cell.y < 0) {
    return true;
  }
  if (any(cell < vec3i(0)) || any(cell >= vec3i(params.gridSize))) {
    return false;
  }
  let inside = vec3u(cell);
  return counts[cellIndex(inside)] >= FULL_CELL ||
    f32(cell.y) + 0.5 < ground[inside.x + params.gridSize.x * inside.z].x;
}

fn isBuried(position: vec3f) -> bool {
  let cell = vec3i(cellAt(position));
  for (var axis = 0; axis < 3; axis++) {
    var step = vec3i(0);
    step[axis] = 1;
    if (!isFull(cell + step) || !isFull(cell - step)) {
      return false;
    }
  }
  return true;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.particleCount) {
    return;
  }
  if (hidesBuried && isBuried(particlePosition(id.x))) {
    return;
  }
  visible[atomicAdd(&draw[1], 1u)] = id.x;
}
