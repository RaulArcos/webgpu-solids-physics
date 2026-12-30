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

// Of this body in `contacts`: the first one, and how many there are.
var<private> firstContact: u32;
var<private> contactCount: u32;
// The part that each of them is on, and the number of the wheel plus 1 if that is on a spring.
var<private> contactPart: array<u32, MAX_CONTACTS>;
var<private> contactWheel: array<u32, MAX_CONTACTS>;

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

fn findContact(part: u32, n: u32, slot: u32) {
  let extent = colliders[part].extent;
  let place = placeOf(part, n / 2u);
  let across = (f32(n & 1u) - 0.5) * extent.z;
  let outward = vec3f(sin(place.angle), -cos(place.angle), 0.0);
  let local = vec3f(place.along, 0.0, across) + extent.y * outward;
  let onSpring = isSprung(part);
  let wheel = ((n / 2u) / WHEEL_POINTS) & 3u;
  let rise = select(0.0, attachments[part].rise[wheel], onSpring);
  let point = colliders[part].center + rotate(colliders[part].rotation, local + vec3f(0.0, rise, 0.0));
  contactPart[slot - firstContact] = part;
  contactWheel[slot - firstContact] = select(0u, wheel + 1u, onSpring);
  contacts[slot].rebound = 0.0;
  if (onSpring && standOnRoad(part, n, slot, point, outward)) {
    return;
  }
  let soil = soilAt(point.xz);
  let depth = soil.height - point.y;
  contacts[slot].limit = 0.0;
  if (soil.height == 0.0 || depth <= 0.0 || point.y > soil.surface + TOUCHING) {
    contacts[slot].push = 0.0;
    contacts[slot].drag = vec3f(0.0);
    return;
  }
  let kind = kindOf(soil.look);
  let cohesion = cohesionOf(kind, wetnessOf(soil.look));
  let factors = materials[kind].bearing;
  let firmness = min((depth + soil.packed) * params.cellSize / COMPACTION, 1.0);
  let strength = firmness * (cohesion * factors.x + factors.y * depth + factors.z * 2.0 * extent.z);
  let area = place.length * extent.z;
  contacts[slot].arm = point - center;
  contacts[slot].normal = -rotate(colliders[part].rotation, outward);
  contacts[slot].limit = strength * area;
  contacts[slot].hold = cohesion * area;
  contacts[slot].slope = min(materials[kind].slope, attachments[part].friction);
  contacts[slot].belt = rotate(colliders[part].rotation, steered(part, n / 2u, outward));
  // Starting from the last substep, a few rounds are enough for many contacts.
  contacts[slot].push = min(contacts[slot].push, strength * area);
}

fn pushAt(body: u32, contact: u32, impulse: vec3f) {
  if (contactWheel[contact - firstContact] > 0u) {
    pushWheel(body, contact, impulse);
    return;
  }
  velocity += impulse * bodies[body].inverseMass;
  spin += applyInverseInertia(body, cross(contacts[contact].arm, impulse));
}

fn giveAlong(body: u32, arm: vec3f, direction: vec3f) -> f32 {
  let lever = cross(arm, direction);
  return bodies[body].inverseMass + dot(lever, applyInverseInertia(body, lever));
}

fn solveContact(body: u32, i: u32) {
  let part = contactPart[i - firstContact];
  let normal = contacts[i].normal;
  let arm = contacts[i].arm;
  let onPart = arm + center - colliders[part].center;
  let own = partVelocity[part] + cross(partSpin[part], onPart);
  let onSpring = contactWheel[i - firstContact] > 0u;

  var approach = dot(velocity + cross(spin, arm) + own, normal);
  var give = 0.0;
  if (onSpring) {
    approach = dot(wheelVelocity(i), normal) - contacts[i].rebound;
    give = giveOfWheel(body, i, normal);
  } else {
    give = giveAlong(body, arm, normal);
  }
  let push = clamp(contacts[i].push - approach / give, 0.0, contacts[i].limit);
  pushAt(body, i, normal * (push - contacts[i].push));
  contacts[i].push = push;

  var moving = velocity + cross(spin, arm) + own + contacts[i].belt;
  if (onSpring) {
    moving = wheelVelocity(i) + contacts[i].belt * attachments[part].rim[contactWheel[i - firstContact] - 1u];
  }
  let along = moving - normal * dot(moving, normal);
  let speed = length(along);
  var most = contacts[i].slope * push + contacts[i].hold;
  if (onSpring) {
    most = min(most, BEST_GRIP * push);
  }
  var drag = contacts[i].drag;
  if (speed > 1e-7) {
    if (onSpring) {
      let wheelGive = giveOfWheel(body, i, along / speed);
      let creep = creepOf(i) / max(most, 1e-9);
      drag = (drag - along / wheelGive) / (1.0 + creep / wheelGive);
    } else {
      drag -= along / giveAlong(body, arm, along / speed);
    }
  }
  drag *= min(1.0, most / max(length(drag), 1e-9));
  pushAt(body, i, drag - contacts[i].drag);
  contacts[i].drag = drag;
}

fn standOnSoil(body: u32) {
  firstContact = body * MAX_CONTACTS;
  contactCount = 0u;
  for (var n = 0u; n < partCount; n++) {
    let part = parts[n];
    if (attachments[part].rolls == 0u) {
      continue;
    }
    let count = min(pointCount(part), MAX_CONTACTS - contactCount);
    for (var i = 0u; i < count; i++) {
      findContact(part, i, firstContact + contactCount + i);
    }
    contactCount += count;
  }
  driveWheels(body);
  // The first round only repeats what the soil gave before.
  for (var turn = 0u; turn < (SOIL_ROUNDS + 1u) * contactCount; turn++) {
    if (turn % contactCount == 0u && turn > 0u) {
      holdWheels(body);
    }
    let slot = firstContact + turn % contactCount;
    if (contacts[slot].limit == 0.0) {
      continue;
    }
    if (turn < contactCount) {
      pushAt(body, slot, contacts[slot].normal * contacts[slot].push + contacts[slot].drag);
    } else {
      solveContact(body, slot);
    }
  }
  holdWheels(body);
  moveWheels();
  for (var slot = firstContact; slot < firstContact + contactCount; slot++) {
    if (contacts[slot].limit > 0.0) {
      let impulse = contacts[slot].normal * contacts[slot].push + contacts[slot].drag;
      let part = contactPart[slot - firstContact];
      forces[part] += impulse;
      torques[part] += cross(contacts[slot].arm + center - colliders[part].center, impulse);
    }
  }
}
