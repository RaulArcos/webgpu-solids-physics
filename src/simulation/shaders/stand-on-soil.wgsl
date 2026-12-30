// Wheels and tracks on soil, after Terzaghi's formula for the load that soil can bear and Coulomb's for
// how well it holds sideways. Below that load they stand as on rock. Above it they sink, until enough of
// them touches the ground or they are deep enough.

// Points along the flat part of a track, and angles from the lowest point of a wheel or a round end.
const TRACK_POINTS = 8u;
const WHEEL_POINTS = 7u;
const WHEEL_ANGLE = 0.26;
const END_POINTS = 2u;
// Cells. A shorter flat part is that of a drum.
const SHORTEST_TRACK = 0.5;
const END_ANGLE = 0.4;
const SOIL_ROUNDS = 4u;
// Cells above the soil that still count as touching it, since its surface is only known once per frame.
const TOUCHING = 0.2;

// A place of a wheel or a track that touches the ground.
struct Touch {
  // From the centre of mass.
  arm: vec3f,
  part: u32,
  // Out of the ground.
  normal: vec3f,
  // Index of the wheel plus 1 if that is on a spring.
  wheel: u32,
  // Speed of the wheel or the belt over the ground if it does not slip, backwards. 1 for wheels on springs.
  belt: vec3f,
  // Most momentum per substep that the soil can give, or 0 without contact.
  limit: f32,
  // What it gives: sideways, and out of the ground.
  drag: vec3f,
  push: f32,
  // Most that it gives sideways: the part that is cohesion, and for every bit of `push`.
  hold: f32,
  slope: f32,
  // What it gives sideways on top of that, from the soil that the tread has to push away.
  bite: f32,
  // The same for each unit that presses down, since that presses the soil between the lugs together.
  grab: f32,
  // Speed at which it is pushed out of the ground.
  rebound: f32,
  // How much faster it gets along the normal for each unit of momentum.
  give: f32,
}

// Shared memory, because the solver goes through them many times.
var<workgroup> touches: array<Touch, MAX_CONTACTS>;
// Those that touch the ground in this substep.
var<private> touching: array<u32, MAX_CONTACTS>;
var<private> touchingCount: u32;

struct Soil {
  // Cells, or 0 for none.
  // Before a machine came, and now that it has pressed it down.
  height: f32,
  surface: f32,
  packed: f32,
  look: u32,
}

fn soilAt(place: vec2f) -> Soil {
  let last = vec2f(params.worldSize.xz) - 1.0;
  let p = clamp(place - 0.5, vec2f(0.0), last);
  let low = vec2u(p);
  let f = p - vec2f(low);
  var height = 0.0;
  var surface = 0.0;
  var packed = 0.0;
  var share = 0.0;
  for (var i = 0u; i < 4u; i++) {
    let side = vec2u(i & 1u, i >> 1u);
    let index = columnIndex(min(low + side, vec2u(last)));
    let weights = select(1.0 - f, f, side == vec2u(1u));
    let weight = weights.x * weights.y;
    if (footings[index].height > 0.0) {
      height += weight * footings[index].height;
      surface += weight * min(footings[index].height, footings[index].pressed);
      packed += weight * footings[index].packed;
      share += weight;
    }
  }
  if (share < 0.05) {
    return Soil(0.0, 0.0, 0.0, 0u);
  }
  return Soil(height / share, surface / share, packed / share, footings[columnIndex(vec2u(round(p)))].soil);
}

// How hard damp grains stick together, like tensionLimit in grid-to-particles.wgsl.
fn cohesionOf(kind: u32, wetness: f32) -> f32 {
  let damp = mix(materials[kind].cohesion, materials[kind].dampCohesion, smoothstep(0.0, 0.3, wetness));
  return damp * (1.0 - 0.85 * smoothstep(0.6, 1.0, wetness));
}

// How many places of a part can touch the ground.
fn pointCount(part: u32) -> u32 {
  if (attachments[part].axleCount > 0u) {
    return attachments[part].axleCount * 2u * WHEEL_POINTS;
  }
  let flat = colliders[part].extent.x - colliders[part].extent.y;
  return select(2u * (TRACK_POINTS + 2u * END_POINTS), 2u * WHEEL_POINTS, flat < SHORTEST_TRACK);
}

struct Place {
  // Along the part, and the angle from its lowest point.
  along: f32,
  angle: f32,
  // Length of the piece that it stands for.
  length: f32,
}

// The nth place seen from the side. A wheel has them on an arc, and a track below its flat part and on
// its round ends.
fn placeOf(part: u32, n: u32) -> Place {
  let extent = colliders[part].extent;
  let flat = extent.x - extent.y;
  let axles = attachments[part].axleCount;
  if (axles > 0u || flat < SHORTEST_TRACK) {
    let angle = (f32(n % WHEEL_POINTS) - f32(WHEEL_POINTS / 2u)) * WHEEL_ANGLE;
    let along = select(0.0, attachments[part].axles[(n / WHEEL_POINTS) & 3u], axles > 0u);
    return Place(along, angle, WHEEL_ANGLE * extent.y);
  }
  if (n < TRACK_POINTS) {
    let gap = 2.0 * flat / f32(TRACK_POINTS);
    return Place((f32(n) + 0.5) * gap - flat, 0.0, gap);
  }
  let side = select(-1.0, 1.0, (n & 1u) == 0u);
  return Place(side * flat, side * f32((n - TRACK_POINTS) / 2u + 1u) * END_ANGLE, END_ANGLE * extent.y);
}

// Which way the nth place of a part runs over the ground, seen from the part.
fn steered(part: u32, n: u32, outward: vec3f) -> vec3f {
  let speed = select(attachments[part].belt, 1.0, isSprung(part));
  let belt = beltVelocity(speed, vec4f(0.0, 0.0, 0.0, 1.0), outward);
  let isWheel = attachments[part].axleCount > 0u;
  let angle = select(0.0, attachments[part].steering[(n / WHEEL_POINTS) & 3u], isWheel);
  return vec3f(belt.x * cos(angle), belt.y, belt.z - belt.x * sin(angle));
}

// Share of the load on the tread that is still there where the soil gives way in front of a lug.
const LOAD_BEHIND = 0.4;

// What the soil between the lugs of a tread holds on top of friction: as much as a wall that is pushed into it
// (Rankine's passive pressure). x is for each cell across, from the weight of the soil and from how it sticks
// together, and y is for each unit of load on it. `depth` is that of the tips.
fn biteOf(part: u32, kind: u32, cohesion: f32, depth: f32, along: f32) -> vec2f {
  let engaged = min(attachments[part].lugs, depth);
  if (engaged <= 0.0) {
    return vec2f(0.0);
  }
  let slope = materials[kind].slope;
  let root = sqrt(1.0 + slope * slope) + slope;
  let pressure = root * root * materials[kind].weight * (depth - 0.5 * engaged) + 2.0 * cohesion * root;
  let lugs = engaged / attachments[part].lugGap;
  return vec2f(pressure * along, LOAD_BEHIND * root * root) * lugs;
}

fn findContact(part: u32, n: u32, slot: u32, firstWheel: u32) {
  let extent = colliders[part].extent;
  let place = placeOf(part, n / 2u);
  let across = (f32(n & 1u) - 0.5) * extent.z;
  let outward = vec3f(sin(place.angle), -cos(place.angle), 0.0);
  let local = vec3f(place.along, 0.0, across) + extent.y * outward;
  let onSpring = isSprung(part);
  let axle = ((n / 2u) / WHEEL_POINTS) & 3u;
  let rise = select(0.0, attachments[part].rise[axle], onSpring);
  let point = colliders[part].center + rotate(colliders[part].rotation, local + vec3f(0.0, rise, 0.0));
  var touch = Touch();
  touch.part = part;
  touch.wheel = select(0u, firstWheel + axle + 1u, onSpring);
  touch.arm = point - center;
  touch.belt = rotate(colliders[part].rotation, steered(part, n / 2u, outward));
  // Starting from the last substep, a few rounds are enough for many contacts.
  touch.push = contacts[slot].push;
  touch.drag = contacts[slot].drag;
  if (!(onSpring && standOnRoad(&touch, point, outward))) {
    sinkIntoSoil(&touch, point, outward, place.length);
  }
  if (onSpring) {
    touch.give = giveOfWheel(touch, touch.normal);
  } else {
    touch.give = giveAlong(touch.arm, touch.normal);
  }
  touches[slot % MAX_CONTACTS] = touch;
}

// Soil under a place of a wheel or a track that stands for a piece of so many cells.
fn sinkIntoSoil(touch: ptr<function, Touch>, point: vec3f, outward: vec3f, along: f32) {
  let part = (*touch).part;
  let extent = colliders[part].extent;
  let soil = soilAt(point.xz);
  let depth = soil.height - point.y;
  if (soil.height == 0.0 || depth <= 0.0 || point.y > soil.surface + TOUCHING) {
    (*touch).push = 0.0;
    (*touch).drag = vec3f(0.0);
    return;
  }
  let kind = kindOf(soil.look);
  let cohesion = cohesionOf(kind, wetnessOf(soil.look));
  let factors = materials[kind].bearing;
  let firmness = min((depth + soil.packed) * params.cellSize / COMPACTION, 1.0);
  let strength = firmness * (cohesion * factors.x + factors.y * depth + factors.z * 2.0 * extent.z);
  let area = along * extent.z;
  let bite = biteOf(part, kind, cohesion, depth, along);
  (*touch).normal = -rotate(colliders[part].rotation, outward);
  (*touch).limit = strength * area;
  (*touch).hold = cohesion * area;
  (*touch).bite = bite.x * extent.z;
  (*touch).grab = bite.y;
  (*touch).slope = min(materials[kind].slope, attachments[part].friction);
  (*touch).push = min((*touch).push, strength * area);
}

fn giveAlong(arm: vec3f, direction: vec3f) -> f32 {
  let lever = cross(arm, direction);
  return inverseMass + dot(lever, applyInverseInertia(lever));
}

fn pushAt(touch: Touch, impulse: vec3f) {
  if (touch.wheel > 0u) {
    pushWheel(touch, impulse);
    return;
  }
  velocity += impulse * inverseMass;
  spin += applyInverseInertia(cross(touch.arm, impulse));
}

fn solveContact(slot: u32) {
  let touch = touches[slot];
  let normal = touch.normal;
  let arm = touch.arm;
  let onSpring = touch.wheel > 0u;
  var own = vec3f(0.0);
  if (!onSpring) {
    let onPart = arm + center - colliders[touch.part].center;
    own = partVelocity[touch.part] + cross(partSpin[touch.part], onPart);
  }

  var approach = dot(velocity + cross(spin, arm) + own, normal);
  if (onSpring) {
    approach = dot(wheelVelocity(touch), normal) - touch.rebound;
  }
  let push = clamp(touch.push - approach / touch.give, 0.0, touch.limit);
  pushAt(touch, normal * (push - touch.push));

  var moving = velocity + cross(spin, arm) + own + touch.belt;
  if (onSpring) {
    moving = wheelVelocity(touch) + touch.belt * wheels[touch.wheel - 1u].rim;
  }
  let along = moving - normal * dot(moving, normal);
  let speed = length(along);
  var most = touch.slope * push + touch.hold;
  if (onSpring) {
    most = attachments[touch.part].grip * min(most, BEST_GRIP * push);
  }
  most += select(0.0, touch.bite + touch.grab * push, push > 0.0);
  var drag = touch.drag;
  if (speed > 1e-7) {
    if (onSpring) {
      let wheelGive = giveOfWheel(touch, along / speed);
      let creep = creepOf(touch) / max(most, 1e-9);
      drag = (drag - along / wheelGive) / (1.0 + creep / wheelGive);
    } else {
      drag -= along / giveAlong(arm, along / speed);
    }
  }
  drag *= min(1.0, most / max(length(drag), 1e-9));
  pushAt(touch, drag - touch.drag);
  touches[slot].push = push;
  touches[slot].drag = drag;
}

// Every invocation of a workgroup finds some of the contacts of its body, and some of its wheels.
fn prepareContacts(body: u32, invocation: u32) {
  up = rotate(orientation, vec3f(0.0, 1.0, 0.0));
  for (var n = 0u; n < partCount; n++) {
    let part = parts[n];
    if (attachments[part].rolls == 0u) {
      continue;
    }
    let firstWheel = wheelCount;
    if (isSprung(part)) {
      let axles = min(attachments[part].axleCount, MAX_WHEELS - wheelCount);
      for (var i = 0u; i < axles; i++) {
        if ((firstWheel + i) % WORKERS == invocation) {
          mountWheel(firstWheel + i, part, i);
        }
      }
      wheelCount += axles;
    }
    let count = min(pointCount(part), MAX_CONTACTS - contactCount);
    // The first one of them that is for this invocation.
    let first = (invocation + WORKERS - contactCount % WORKERS) % WORKERS;
    for (var i = first; i < count; i += WORKERS) {
      findContact(part, i, body * MAX_CONTACTS + contactCount + i, firstWheel);
    }
    contactCount += count;
  }
}

// For the next substep.
fn keepContacts(body: u32, invocation: u32) {
  for (var i = invocation; i < contactCount; i += WORKERS) {
    contacts[body * MAX_CONTACTS + i] = Contact(touches[i].drag, touches[i].push);
  }
}

fn standOnSoil() {
  // Most of the places are in the air.
  for (var i = 0u; i < contactCount; i++) {
    if (touches[i].limit > 0.0) {
      touching[touchingCount] = i;
      touchingCount++;
    }
  }
  driveWheels();
  // The first round only repeats what the soil gave before.
  for (var i = 0u; i < touchingCount; i++) {
    let touch = touches[touching[i]];
    pushAt(touch, touch.normal * touch.push + touch.drag);
  }
  for (var round = 0u; round < SOIL_ROUNDS; round++) {
    holdWheels();
    for (var i = 0u; i < touchingCount; i++) {
      solveContact(touching[i]);
    }
  }
  holdWheels();
  releaseWheels();
  for (var i = 0u; i < touchingCount; i++) {
    let touch = touches[touching[i]];
    let impulse = touch.normal * touch.push + touch.drag;
    forces[touch.part] += impulse;
    torques[touch.part] += cross(touch.arm + center - colliders[touch.part].center, impulse);
  }
}
