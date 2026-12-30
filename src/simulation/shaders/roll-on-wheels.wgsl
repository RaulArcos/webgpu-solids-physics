// Wheels on springs. Each one is a mass of its own that slides up and down on the machine and turns freely.
// Sideways it is one with the machine. The spring carries the machine, the engine and the brakes turn the
// wheel, and the ground acts on the wheel and not on the machine. All the rest comes from that: wheels that
// spin or lock, a nose that dives, leaning out of bends and jumps.

// Resistance of a tyre on firm ground, as a share of the load.
const ROLLING = 0.015;
// A tyre gives way before it slides. At the limit of its grip it slips by so many m/s, and by this share of
// the speed at which it turns. Stiffer wheels would lock each other in a tight bend.
const CREEP = 0.03;
const SLIP = 0.1;
// However hard the soil sticks together, rubber slides over it at this share of the load.
const BEST_GRIP = 1.1;
const NO_LIMIT = 1e9;
// As shares of the radius of a wheel: a step that is higher than this is a wall.
const HIGHEST_STEP = 0.6;
// Cells above firm ground from which a wheel is told not to move further than down to it.
const CLOSE = 0.05;

var<private> up: vec3f;

fn isSprung(part: u32) -> bool {
  return attachments[part].isSprung == 1u;
}

// Of the machine, where a wheel is mounted.
fn mountOf(part: u32, wheel: u32) -> vec3f {
  let along = vec3f(attachments[part].axles[wheel], 0.0, 0.0);
  return colliders[part].center + rotate(colliders[part].rotation, along) - center;
}

fn mountSpeed(part: u32, wheel: u32) -> f32 {
  return dot(velocity + cross(spin, mountOf(part, wheel)), up);
}

// Pushes a wheel and the machine apart along the spring.
fn pushSpring(body: u32, part: u32, wheel: u32, impulse: f32) {
  let arm = mountOf(part, wheel);
  velocity += up * (impulse * bodies[body].inverseMass);
  spin += applyInverseInertia(body, cross(arm, up * impulse));
  attachments[part].climb[wheel] -= impulse / attachments[part].wheelMass;
}

fn giveOfSpring(body: u32, part: u32, wheel: u32) -> f32 {
  return 1.0 / attachments[part].wheelMass + giveAlong(body, mountOf(part, wheel), up);
}

// Without the way it turns.
fn wheelVelocity(contact: u32) -> vec3f {
  let part = contactPart[contact - firstContact];
  let carried = velocity + cross(spin, contacts[contact].arm);
  return carried + up * (attachments[part].climb[contactWheel[contact - firstContact] - 1u] - dot(carried, up));
}

fn pushWheel(body: u32, contact: u32, impulse: vec3f) {
  let part = contactPart[contact - firstContact];
  let wheel = contactWheel[contact - firstContact] - 1u;
  let along = dot(impulse, up);
  let sideways = impulse - along * up;
  velocity += sideways * bodies[body].inverseMass;
  spin += applyInverseInertia(body, cross(contacts[contact].arm, sideways));
  attachments[part].climb[wheel] += along / attachments[part].wheelMass;
  // The ground pushes through the axle, and only friction turns the wheel.
  attachments[part].rim[wheel] += dot(impulse, contacts[contact].belt) / attachments[part].wheelMass;
}

fn giveOfWheel(body: u32, contact: u32, direction: vec3f) -> f32 {
  let along = dot(direction, up);
  let sideways = direction - along * up;
  let turning = dot(direction, contacts[contact].belt);
  let lever = cross(contacts[contact].arm, sideways);
  return (along * along + turning * turning) / attachments[contactPart[contact - firstContact]].wheelMass +
    dot(sideways, sideways) * bodies[body].inverseMass + dot(lever, applyInverseInertia(body, lever));
}

// Cells per substep that a wheel slips at the limit of its grip.
fn creepOf(contact: u32) -> f32 {
  let rim = attachments[contactPart[contact - firstContact]].rim[contactWheel[contact - firstContact] - 1u];
  return CREEP * params.timeStep / params.cellSize + SLIP * abs(rim);
}

// Firm ground under a place of a wheel, if there is any above the soil.
fn standOnRoad(part: u32, n: u32, slot: u32, point: vec3f, outward: vec3f) -> bool {
  let height = groundAt(point, true);
  let depth = height - point.y;
  if (depth < -CLOSE) {
    return false;
  }
  let radius = colliders[part].extent.y;
  let isWall = depth > HIGHEST_STEP * radius;
  let across = rotate(colliders[part].rotation, -outward);
  contacts[slot].arm = point - center;
  contacts[slot].normal = select(across, roadNormal(point, height, false), isWall);
  contacts[slot].limit = NO_LIMIT;
  contacts[slot].hold = 0.0;
  contacts[slot].slope = attachments[part].friction;
  contacts[slot].belt = rotate(colliders[part].rotation, steered(part, n / 2u, outward));
  contacts[slot].rebound = select(min(depth * params.timeStep / EASE_SECONDS, MAX_PUSH_OUT), depth, depth < 0.0);
  return true;
}

// Once per substep, before the ground: gravity, the engine, and what springs and brakes gave before.
fn driveWheels(body: u32) {
  up = rotate(orientation, vec3f(0.0, 1.0, 0.0));
  for (var n = 0u; n < partCount; n++) {
    let part = parts[n];
    if (!isSprung(part)) {
      continue;
    }
    for (var i = 0u; i < attachments[part].axleCount; i++) {
      attachments[part].climb[i] += dot(params.gravity, up);
      pushSpring(body, part, i, attachments[part].sprung[i]);

      let speed = attachments[part].rim[i];
      let force = attachments[part].drive[i];
      let isTooFast = speed * sign(force) > attachments[part].topSpeed;
      let share = min(attachments[part].fullSpeed / max(abs(speed), 1e-9), 1.0);
      attachments[part].rim[i] += select(force * share, 0.0, isTooFast) / attachments[part].wheelMass;
      attachments[part].rim[i] += attachments[part].held[i] / attachments[part].wheelMass;
    }
  }
}

// The springs and the brakes. They take turns with the ground until all of them agree: what a spring gives
// depends on how the wheel moves in this substep, and that on what the ground gives.
fn holdWheels(body: u32) {
  for (var n = 0u; n < partCount; n++) {
    let part = parts[n];
    if (!isSprung(part)) {
      continue;
    }
    for (var i = 0u; i < attachments[part].axleCount; i++) {
      let most = attachments[part].brakes[i] + ROLLING * attachments[part].springLoad[i];
      let before = attachments[part].held[i];
      let held = clamp(before - attachments[part].rim[i] * attachments[part].wheelMass, -most, most);
      attachments[part].rim[i] += (held - before) / attachments[part].wheelMass;
      attachments[part].held[i] = held;

      let give = giveOfSpring(body, part, i);
      let rate = attachments[part].springRate[i];
      let damping = attachments[part].damping[i];
      let moving = attachments[part].climb[i] - mountSpeed(part, i);
      let wanted = attachments[part].springLoad[i] + rate * (attachments[part].rise[i] + moving) + damping * moving;
      let last = attachments[part].sprung[i];
      let sprung = max(last + (wanted - last) / (1.0 + (rate + damping) * give), 0.0);
      pushSpring(body, part, i, sprung - last);
      attachments[part].sprung[i] = sprung;

      // The ends of the spring.
      let closing = attachments[part].climb[i] - mountSpeed(part, i);
      let next = attachments[part].rise[i] + closing;
      let over = next - clamp(next, -attachments[part].droop, attachments[part].bump);
      if (over != 0.0) {
        pushSpring(body, part, i, over / give);
      }
    }
  }
}

fn moveWheels() {
  for (var n = 0u; n < partCount; n++) {
    let part = parts[n];
    if (!isSprung(part)) {
      continue;
    }
    for (var i = 0u; i < attachments[part].axleCount; i++) {
      let next = attachments[part].rise[i] + attachments[part].climb[i] - mountSpeed(part, i);
      attachments[part].rise[i] = clamp(next, -attachments[part].droop, attachments[part].bump);
    }
  }
}
