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

struct Wheel {
  // From the centre of mass to where it is mounted.
  arm: vec3f,
  part: u32,
  // How the machine turns when the spring pushes it.
  lever: vec3f,
  axle: u32,
  // How much faster wheel and machine move apart for each unit of momentum between them.
  give: f32,
  mass: f32,
  load: f32,
  rate: f32,
  damping: f32,
  // Most momentum per substep that the brakes and the tyre hold back.
  brakes: f32,
  droop: f32,
  bump: f32,
  // Like the fields of an attachment.
  rise: f32,
  climb: f32,
  rim: f32,
  held: f32,
  sprung: f32,
}

// Of this body.
var<workgroup> wheels: array<Wheel, MAX_WHEELS>;
var<private> wheelCount: u32;

fn isSprung(part: u32) -> bool {
  return attachments[part].isSprung == 1u;
}

// Once per substep, before the ground: gravity and the engine.
fn mountWheel(index: u32, part: u32, axle: u32) {
  let along = vec3f(attachments[part].axles[axle], 0.0, 0.0);
  var wheel = Wheel();
  wheel.part = part;
  wheel.axle = axle;
  wheel.arm = colliders[part].center + rotate(colliders[part].rotation, along) - center;
  wheel.lever = applyInverseInertia(cross(wheel.arm, up));
  wheel.mass = attachments[part].wheelMass;
  wheel.give = 1.0 / wheel.mass + giveAlong(wheel.arm, up);
  wheel.load = attachments[part].springLoad[axle];
  wheel.rate = attachments[part].springRate[axle];
  wheel.damping = attachments[part].damping[axle];
  wheel.brakes = attachments[part].brakes[axle] + ROLLING * wheel.load;
  wheel.droop = attachments[part].droop;
  wheel.bump = attachments[part].bump;
  wheel.rise = attachments[part].rise[axle];
  wheel.climb = attachments[part].climb[axle] + dot(params.gravity, up);
  wheel.held = attachments[part].held[axle];
  wheel.sprung = attachments[part].sprung[axle];

  let speed = attachments[part].rim[axle];
  let force = attachments[part].drive[axle];
  let isTooFast = speed * sign(force) > attachments[part].topSpeed;
  let share = min(attachments[part].fullSpeed / max(abs(speed), 1e-9), 1.0);
  wheel.rim = speed + (select(force * share, 0.0, isTooFast) + wheel.held) / wheel.mass;
  wheels[index] = wheel;
}

fn mountSpeed(index: u32) -> f32 {
  return dot(velocity + cross(spin, wheels[index].arm), up);
}

// Pushes a wheel and the machine apart along the spring.
fn pushSpring(index: u32, impulse: f32) {
  velocity += up * (impulse * inverseMass);
  spin += wheels[index].lever * impulse;
  wheels[index].climb -= impulse / wheels[index].mass;
}

// Without the way it turns.
fn wheelVelocity(touch: Touch) -> vec3f {
  let carried = velocity + cross(spin, touch.arm);
  return carried + up * (wheels[touch.wheel - 1u].climb - dot(carried, up));
}

fn pushWheel(touch: Touch, impulse: vec3f) {
  let index = touch.wheel - 1u;
  let along = dot(impulse, up);
  let sideways = impulse - along * up;
  velocity += sideways * inverseMass;
  spin += applyInverseInertia(cross(touch.arm, sideways));
  wheels[index].climb += along / wheels[index].mass;
  // The ground pushes through the axle, and only friction turns the wheel.
  wheels[index].rim += dot(impulse, touch.belt) / wheels[index].mass;
}

fn giveOfWheel(touch: Touch, direction: vec3f) -> f32 {
  let along = dot(direction, up);
  let sideways = direction - along * up;
  let turning = dot(direction, touch.belt);
  let lever = cross(touch.arm, sideways);
  return (along * along + turning * turning) / attachments[touch.part].wheelMass +
    dot(sideways, sideways) * inverseMass + dot(lever, applyInverseInertia(lever));
}

// Cells per substep that a wheel slips at the limit of its grip.
fn creepOf(touch: Touch) -> f32 {
  return CREEP * params.timeStep / params.cellSize + SLIP * abs(wheels[touch.wheel - 1u].rim);
}

// Firm ground under a place of a wheel, if there is any above the soil.
fn standOnRoad(touch: ptr<function, Touch>, point: vec3f, outward: vec3f) -> bool {
  let part = (*touch).part;
  let height = groundAt(point, true);
  let depth = height - point.y;
  if (depth < -CLOSE) {
    return false;
  }
  let radius = colliders[part].extent.y;
  let isWall = depth > HIGHEST_STEP * radius;
  let across = rotate(colliders[part].rotation, -outward);
  (*touch).normal = select(across, roadNormal(point, height, false), isWall);
  (*touch).limit = NO_LIMIT;
  (*touch).slope = attachments[part].friction;
  (*touch).rebound = select(min(depth * params.timeStep / EASE_SECONDS, MAX_PUSH_OUT), depth, depth < 0.0);
  return true;
}

// What the springs gave in the last substep.
fn driveWheels() {
  for (var i = 0u; i < wheelCount; i++) {
    pushSpring(i, wheels[i].sprung);
  }
}

// The springs and the brakes. They take turns with the ground until all of them agree: what a spring gives
// depends on how the wheel moves in this substep, and that on what the ground gives.
fn holdWheels() {
  for (var i = 0u; i < wheelCount; i++) {
    let wheel = wheels[i];
    let held = clamp(wheel.held - wheel.rim * wheel.mass, -wheel.brakes, wheel.brakes);
    wheels[i].rim += (held - wheel.held) / wheel.mass;
    wheels[i].held = held;

    let moving = wheel.climb - mountSpeed(i);
    let wanted = wheel.load + wheel.rate * (wheel.rise + moving) + wheel.damping * moving;
    let stiffness = (wheel.rate + wheel.damping) * wheel.give;
    let sprung = max(wheel.sprung + (wanted - wheel.sprung) / (1.0 + stiffness), 0.0);
    pushSpring(i, sprung - wheel.sprung);
    wheels[i].sprung = sprung;

    // The ends of the spring.
    let next = wheel.rise + wheels[i].climb - mountSpeed(i);
    let over = next - clamp(next, -wheel.droop, wheel.bump);
    if (over != 0.0) {
      pushSpring(i, over / wheel.give);
    }
  }
}

// Moves them, and keeps them for the next substep.
fn releaseWheels() {
  for (var i = 0u; i < wheelCount; i++) {
    let wheel = wheels[i];
    // What makes a wheel turn faster turns the machine the other way. In the air, the throttle lifts the nose
    // and the brakes lower it.
    let faster = wheel.rim - attachments[wheel.part].rim[wheel.axle];
    let axis = rotate(colliders[wheel.part].rotation, vec3f(0.0, 0.0, 1.0));
    spin += applyInverseInertia(axis * (wheel.mass * colliders[wheel.part].extent.y * faster));
    let next = wheel.rise + wheel.climb - mountSpeed(i);
    attachments[wheel.part].rise[wheel.axle] = clamp(next, -wheel.droop, wheel.bump);
    attachments[wheel.part].climb[wheel.axle] = wheel.climb;
    attachments[wheel.part].rim[wheel.axle] = wheel.rim;
    attachments[wheel.part].held[wheel.axle] = wheel.held;
    attachments[wheel.part].sprung[wheel.axle] = wheel.sprung;
  }
}
