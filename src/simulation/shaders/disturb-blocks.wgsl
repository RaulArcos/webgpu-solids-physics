// Sleep, part 1: blocks calm down by themselves, and anything that pushes them wakes them up.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read_write> restlessness: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read> colliders: array<Collider, MAX_COLLIDERS>;
@group(0) @binding(3) var<storage, read> attachments: array<Attachment, MAX_COLLIDERS>;
@group(0) @binding(4) var<storage, read> grid: array<vec4f>;

// The grid also remembers the mass of grains that sleep.
fn hasGrains(corner: vec3u) -> bool {
  for (var i = 0u; i < BLOCK_SIZE * BLOCK_SIZE * BLOCK_SIZE; i++) {
    let place = vec3u(i % BLOCK_SIZE, (i / BLOCK_SIZE) % BLOCK_SIZE, i / (BLOCK_SIZE * BLOCK_SIZE));
    let cell = corner + place;
    if (all(cell < params.gridSize) &&
      grid[cell.x + params.gridSize.x * (cell.y + params.gridSize.y * cell.z)].w > 0.0) {
      return true;
    }
  }
  return false;
}

fn isDisturbed(center: vec3f) -> bool {
  let reach = f32(BLOCK_SIZE);
  if (params.stirStrength > 0.0) {
    let offset = center - params.stirOrigin;
    let fromRay = offset - params.stirDirection * dot(offset, params.stirDirection);
    if (length(fromRay) < params.stirRadius + reach) {
      return true;
    }
  }
  for (var i = 0u; i < MAX_COLLIDERS; i++) {
    if (colliders[i].shape == SHAPE_NONE) {
      continue;
    }
    let collider = loadCollider(i);
    let isMoving = collider.inverseMass > 0.0 || any(collider.velocity != vec3f(0.0)) ||
      any(collider.angularVelocity != vec3f(0.0)) ||
      // Sleeping grains push on nothing, which would read as no load.
      attachments[i].measured == 1u;
    if (isMoving && colliderSurface(collider, center).distance < reach) {
      return true;
    }
  }
  return false;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let count = params.blockCount;
  if (id.x >= arrayLength(&restlessness)) {
    return;
  }
  let block = vec3u(id.x % count.x, (id.x / count.x) % count.y, id.x / (count.x * count.y));
  let center = vec3f(cellStoredAt(block * BLOCK_SIZE)) + 0.5 * f32(BLOCK_SIZE);
  let before = atomicLoad(&restlessness[id.x]);
  let left = before & RESTLESS;
  let entering = (before / ENTERING) & 3u;
  // A hull reaches into many blocks that hold nothing but water.
  let isTouched = isDisturbed(center) && hasGrains(block * BLOCK_SIZE);
  let touch = select(0u, TOUCHED, isTouched);
  atomicStore(&restlessness[id.x], (max(left, 1u) - 1u) | ((max(entering, 1u) - 1u) * ENTERING) | touch);
}
