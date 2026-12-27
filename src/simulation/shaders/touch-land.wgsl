// Notes in which columns grains are moving, and where wheels and belts press on the ground. One invocation for each column of blocks.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> restlessness: array<u32>;
@group(0) @binding(2) var<storage, read_write> land: array<LandColumn>;
@group(0) @binding(3) var<storage, read> colliders: array<Collider, MAX_COLLIDERS>;

// Cells between a belt and the ground that it still presses on.
const CLOSE = 0.6;

fn isUnderBelt(position: vec3f) -> bool {
  for (var i = 0u; i < MAX_COLLIDERS; i++) {
    if (colliders[i].shape != SHAPE_TRACK) {
      continue;
    }
    let collider = loadCollider(i);
    let place = unrotate(collider.rotation, position - collider.center);
    if (all(abs(place) < collider.extent + vec3f(0.0, CLOSE, 0.0)) && place.y < 0.0) {
      return true;
    }
  }
  return false;
}


@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let blocks = params.blockCount;
  if (id.x >= blocks.x * blocks.z) {
    return;
  }
  let stored = vec3u(id.x % blocks.x, 0u, id.x / blocks.x);
  var isMoving = false;
  for (var y = 0u; y < blocks.y; y++) {
    isMoving = isMoving || (restlessness[blockIndex(vec3u(stored.x, y, stored.z))] & RESTLESS) != 0u;
  }
  let corner = cellStoredAt(stored * BLOCK_SIZE).xz;
  for (var i = 0u; i < BLOCK_SIZE * BLOCK_SIZE; i++) {
    let column = corner + vec2u(i % BLOCK_SIZE, i / BLOCK_SIZE);
    if (all(column < params.worldSize.xz)) {
      let index = landIndex(column);
      let isPressed = isUnderBelt(vec3f(f32(column.x) + 0.5, land[index].height, f32(column.y) + 0.5));
      land[index].state |= select(0u, STIRRED, isMoving) | select(0u, BARE | PRESSED, isPressed);
    }
  }
}
