// Footing, part 2: how high the soil reaches in every column near a machine.
//
// Below a wheel, the height from before it got there is kept. How deep the wheel is in it then decides
// how much the soil can carry. The grains cannot tell that, since the solver's are far softer than real
// soil and give way under any load.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> grid: array<vec4f>;
@group(0) @binding(2) var<storage, read> ground: array<vec2f>;
@group(0) @binding(3) var<uniform> materials: array<Material, MAX_MATERIALS>;
@group(0) @binding(4) var<storage, read> bodies: array<Body, MAX_BODIES>;
@group(0) @binding(5) var<storage, read> attachments: array<Attachment, MAX_COLLIDERS>;
@group(0) @binding(6) var<storage, read> colliders: array<Collider, MAX_COLLIDERS>;
@group(0) @binding(7) var<storage, read> tops: array<u32>;
@group(0) @binding(8) var<storage, read_write> footings: array<Footing>;

// Cells that the grains may differ from what is known before that counts as a change.
const UNEVEN = 0.3;
// Cells that they have to be missing below a wheel until it has nothing left to stand on.
const UNDERMINED = 1.2;
// Cells above the rock in which the grid is still half empty.
const BED_NODES = 2u;

// Where the mass per cell drops below half of that of material at rest, or 0 without any.
fn measuredHeight(column: vec2u, bed: f32, restingMass: f32) -> f32 {
  let first = u32(max(bed, 0.0));
  var below = 0.0;
  for (var y = first; y < params.gridSize.y; y++) {
    let mass = grid[cellIndex(vec3u(column.x, y, column.y))].w;
    if (mass < 0.5 * restingMass) {
      if (below >= 0.5 * restingMass) {
        return f32(y) - 0.5 + (below - 0.5 * restingMass) / (below - mass);
      }
      if (y >= first + BED_NODES) {
        return 0.0;
      }
    }
    below = mass;
  }
  return 0.0;
}

// How far a point of a part is above its lowest line, in cells, or a lot where no wheel is.
fn wheelRise(part: u32, along: f32) -> f32 {
  var lifted = 0.0;
  let extent = colliders[part].extent;
  let flat = max(extent.x - extent.y, 0.0);
  var off = abs(along) - flat;
  if (attachments[part].axleCount > 0u) {
    off = UNPRESSED;
    for (var i = 0u; i < attachments[part].axleCount; i++) {
      let away = abs(along - attachments[part].axles[i]);
      if (away < off) {
        off = away;
        lifted = attachments[part].rise[i];
      }
    }
  }
  off = max(off, 0.0);
  return select(UNPRESSED, lifted + extent.y - sqrt(max(extent.y * extent.y - off * off, 0.0)), off < extent.y);
}

struct Wheel {
  // Whether a machine is over the column, and how low its wheels are there.
  isThere: bool,
  bottom: f32,
}

fn wheelAbove(place: vec2f, known: f32) -> Wheel {
  var wheel = Wheel(false, UNPRESSED);
  for (var i = 0u; i < MAX_COLLIDERS; i++) {
    if (attachments[i].rolls == 0u) {
      continue;
    }
    let center = colliders[i].center;
    let rotation = colliders[i].rotation;
    let away = vec3f(place.x - center.x, 0.0, place.y - center.z);
    let local = unrotate(rotation, away);
    if (abs(local.x) > colliders[i].extent.x || abs(local.z) > colliders[i].extent.z + 0.25) {
      continue;
    }
    let up = rotate(rotation, vec3f(0.0, 1.0, 0.0));
    let lowest = center.y - (dot(away, up) + colliders[i].extent.y) / max(up.y, 0.3);
    wheel.isThere = wheel.isThere || lowest < known + 1.0;
    wheel.bottom = min(wheel.bottom, lowest + wheelRise(i, local.x));
  }
  return wheel;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&footings)) {
    return;
  }
  let size = params.gridSize;
  let column = cellStoredAt(vec3u(id.x % size.x, 0u, id.x / size.x)).xz;
  let place = vec2f(column) + 0.5;
  if (tops[id.x] == 0u || !isNearMachine(place)) {
    footings[id.x].height = 0.0;
    footings[id.x].packed = 0.0;
    return;
  }
  let known = footings[id.x].height;
  let pressed = footings[id.x].pressed;
  let restingMass = PARTICLES_PER_CELL * materials[kindOf(tops[id.x])].density;
  let measured = measuredHeight(column, ground[id.x].x, restingMass);
  let wheel = wheelAbove(place, known);
  var height = known;
  var low = UNPRESSED;
  var packed = footings[id.x].packed;
  if (known == 0.0 || measured == 0.0) {
    height = measured;
    packed = 0.0;
  } else if (wheel.isThere) {
    low = min(pressed, wheel.bottom);
    if (measured < min(known, low) - UNDERMINED) {
      height = measured;
      low = UNPRESSED;
      packed = 0.0;
    }
  } else {
    // The wheel has left, and its track is the new surface.
    height = min(known, pressed);
    packed += known - height;
    let change = max(abs(measured - height) - UNEVEN, 0.0);
    height += sign(measured - height) * change;
    packed = max(packed - change, 0.0);
  }
  footings[id.x].height = height;
  footings[id.x].pressed = low;
  footings[id.x].packed = packed;
  footings[id.x].soil = tops[id.x] & 0xffffu;
}
