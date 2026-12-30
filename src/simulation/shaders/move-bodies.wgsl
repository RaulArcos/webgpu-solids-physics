// Step 3b of 4: machines made of several solids. All forces on the parts add up on the body. It
// moves, stands on the solid ground, and takes its parts along.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read_write> colliders: array<Collider, MAX_COLLIDERS>;
@group(0) @binding(2) var<storage, read_write> reactions: array<Reaction, MAX_COLLIDERS>;
@group(0) @binding(3) var<storage, read_write> attachments: array<Attachment, MAX_COLLIDERS>;
@group(0) @binding(4) var<storage, read_write> bodies: array<Body, MAX_BODIES>;
// What most parts stand on, and in x of the other one the firm ground below what can be dug.
@group(0) @binding(5) var<storage, read> ground: array<vec2f>;
@group(0) @binding(6) var<storage, read> firmGround: array<vec2f>;
@group(0) @binding(7) var<storage, read> footings: array<Footing>;
// MAX_CONTACTS for each body. They keep what the soil gave in the last substep.
@group(0) @binding(8) var<storage, read_write> contacts: array<Contact>;
@group(0) @binding(9) var<uniform> materials: array<Material, MAX_MATERIALS>;

// Seconds over which the loads that are read back are averaged.
const LOAD_SECONDS = 0.05;
const CONTACT_ROUNDS = 3;
// Invocations that share the work on one body.
const WORKERS = 32u;
// Share per substep of an overlap with the ground that is pushed out, and the most of it in cells.
const PUSH_OUT = 0.1;
const MAX_PUSH_OUT = 0.03;
// Seconds that wheels take for it, like tyres and springs that give. Any faster would throw a machine up.
const EASE_SECONDS = 0.08;
const GROUND_FRICTION = 0.8;
// Slope from which firm ground is the side of a step. Wheels roll over one that is lower than this share
// of their radius, such as the edge of a road.
const STEP_SLOPE = 0.7;
const CLIMBS = 0.5;
// Cells and radians per substep.
const MAX_BODY_SPEED = 0.7;
const MAX_BODY_SPIN = 0.05;
// How far from its origin a body touches the ground, in metres.
const BODY_REACH = 2.5;

// Share per substep of what a guided body is off its way that it catches up.
const CATCH_UP = 0.08;

// Motion of the body, at its centre of mass. That of a guided one is at its origin.
var<private> center: vec3f;
var<private> velocity: vec3f;
var<private> spin: vec3f;
var<private> orientation: vec4f;
// Of the body, in world directions.
var<private> inverseMass: f32;
var<private> inverseInertia: mat3x3f;
// Speeds that each part has within the body, in world directions.
var<private> partVelocity: array<vec3f, MAX_COLLIDERS>;
var<private> partSpin: array<vec3f, MAX_COLLIDERS>;
// Slots of the solids that this body is made of.
var<private> parts: array<u32, MAX_COLLIDERS>;
var<private> partCount: u32;
// Places of its wheels and tracks that could touch the ground.
var<private> contactCount: u32;
var<private> forces: array<vec3f, MAX_COLLIDERS>;
var<private> torques: array<vec3f, MAX_COLLIDERS>;

fn multiply(a: vec4f, b: vec4f) -> vec4f {
  return vec4f(a.w * b.xyz + b.w * a.xyz + cross(a.xyz, b.xyz), a.w * b.w - dot(a.xyz, b.xyz));
}

fn turn(rotation: vec4f, by: vec3f) -> vec4f {
  return normalize(rotation + 0.5 * multiply(vec4f(by, 0.0), rotation));
}

// Reads what stays the same during a substep, since every contact needs it a few times.
fn weighBody(body: u32) {
  inverseMass = bodies[body].inverseMass;
  let own = bodies[body].inverseInertia;
  for (var axis = 0u; axis < 3u; axis++) {
    var along = vec3f(0.0);
    along[axis] = 1.0;
    inverseInertia[axis] = rotate(orientation, own * unrotate(orientation, along));
  }
}

fn applyInverseInertia(torque: vec3f) -> vec3f {
  return inverseInertia * torque;
}

fn heightOf(column: vec2u, digs: bool) -> f32 {
  let index = columnIndex(column);
  return select(ground[index][BODY_GROUND], firmGround[index].x, digs);
}

fn groundAt(position: vec3f, digs: bool) -> f32 {
  let last = vec2f(params.worldSize.xz) - 1.0;
  let p = clamp(position.xz - 0.5, vec2f(0.0), last);
  let low = vec2u(p);
  let high = min(low + 1u, vec2u(last));
  let f = p - vec2f(low);
  return mix(
    mix(heightOf(low, digs), heightOf(vec2u(high.x, low.y), digs), f.x),
    mix(heightOf(vec2u(low.x, high.y), digs), heightOf(high, digs), f.x),
    f.y,
  );
}

fn groundNormal(point: vec3f, digs: bool) -> vec3f {
  var rise = vec2f(0.0);
  for (var side = 0u; side < 4u; side++) {
    let axis = side / 2u;
    let sign = select(-1.0, 1.0, (side & 1u) == 0u);
    var step = vec3f(0.0);
    step[axis * 2u] = sign;
    rise[axis] += sign * groundAt(point - step, digs);
  }
  return normalize(vec3f(rise.x, 2.0, rise.y));
}

// For wheels: the gentler one of the slopes to both sides, so that a road is flat up to its edge. If
// both are steep it is the edge itself, and they roll over one that is low.
fn roadNormal(point: vec3f, height: f32, canClimb: bool) -> vec3f {
  var rise = vec2f(0.0);
  for (var axis = 0u; axis < 2u; axis++) {
    var step = vec3f(0.0);
    step[axis * 2u] = 1.0;
    let ahead = groundAt(point + step, true) - height;
    let behind = height - groundAt(point - step, true);
    rise[axis] = select(0.0, sign(ahead) * min(abs(ahead), abs(behind)), ahead * behind > 0.0);
  }
  if (canClimb && length(rise) > STEP_SLOPE) {
    rise = vec2f(0.0);
  }
  return normalize(vec3f(-rise.x, 1.0, -rise.y));
}

// Stops one point of a part at a surface that does not move, with friction.
fn stopAt(part: u32, point: vec3f, normal: vec3f, depth: f32) {
  if (depth <= 0.0) {
    return;
  }
  let arm = point - center;
  let partCenter = colliders[part].center;
  let surface = beltVelocity(attachments[part].belt, colliders[part].rotation, -normal);
  let moving = velocity + cross(spin, arm) + partVelocity[part] +
    cross(partSpin[part], point - partCenter) + surface;

  let across = cross(arm, normal);
  let give = inverseMass + dot(across, applyInverseInertia(across));
  let share = select(PUSH_OUT, min(params.timeStep / EASE_SECONDS, PUSH_OUT), attachments[part].rolls == 1u);
  let wanted = min(depth * share, MAX_PUSH_OUT);
  let push = max(wanted - dot(moving, normal), 0.0) / give;
  var impulse = normal * push;

  let along = moving - normal * dot(moving, normal);
  let speed = length(along);
  if (speed > 1e-7) {
    let direction = along / speed;
    let lever = cross(arm, direction);
    let giveAlong = inverseMass + dot(lever, applyInverseInertia(lever));
    impulse -= direction * min(speed / giveAlong, GROUND_FRICTION * push);
  }
  velocity += impulse * inverseMass;
  spin += applyInverseInertia(cross(arm, impulse));
  forces[part] += impulse;
  torques[part] += cross(point - partCenter, impulse);
}

// The solid ground below the grains, and the walls of the tank.
fn standOnGround(part: u32) {
  // Wheels on springs do that by themselves, unless the machine lies on its side.
  if (isSprung(part) && up.y > 0.5) {
    return;
  }
  let middle = colliders[part].center;
  // Soil carries wheels in its own way, so here they only touch what is firm.
  let digs = attachments[part].digs > 0.0 || attachments[part].rolls == 1u;
  let radius = colliders[part].radius;
  let size = vec3f(params.worldSize);
  let isNearWall = any(middle.xz - radius < vec2f(0.0)) || any(middle.xz + radius > size.xz);
  // Slopes can be higher next to the middle than below it.
  if (!isNearWall && middle.y - 2.5 * radius > groundAt(middle, digs)) {
    return;
  }
  var extent = colliders[part].extent;
  if (colliders[part].shape == SHAPE_TRACK) {
    // Where its flat part ends.
    extent.x -= 0.8 * extent.y;
  }
  for (var corner = 0u; corner < 8u; corner++) {
    let side = vec3f(vec3u(corner & 1u, (corner >> 1u) & 1u, corner >> 2u)) * 2.0 - 1.0;
    let point = middle + rotate(colliders[part].rotation, side * extent);
    // First the ground, then the four walls. One call for all of them, because compilers paste the
    // function in at every call, and some then take many seconds.
    for (var surface = 0u; surface < select(1u, 5u, isNearWall); surface++) {
      var normal = vec3f(0.0);
      var depth = 0.0;
      if (surface == 0u) {
        let height = groundAt(point, digs);
        if (point.y >= height) {
          continue;
        }
        if (attachments[part].rolls == 1u) {
          normal = roadNormal(point, height, height - point.y < CLIMBS * extent.y);
        } else {
          normal = groundNormal(point, digs);
        }
        depth = (height - point.y) * normal.y;
      } else {
        let axis = ((surface - 1u) / 2u) * 2u;
        let isLow = (surface & 1u) == 1u;
        normal[axis] = select(-1.0, 1.0, isLow);
        depth = select(point[axis] - size[axis], -point[axis], isLow);
      }
      stopAt(part, point, normal, depth);
    }
  }
}

// Moves a part towards where it should be. Without a frame of catching up at the end, a late frame
// would make it jump.
fn advancePart(index: u32) {
  let offset = attachments[index].offset - attachments[index].heldOffset;
  let distance = length(offset);
  let moved = min(max(attachments[index].moveRate, 0.2 * distance), distance);
  let step = select(vec3f(0.0), offset / max(distance, 1e-9) * moved, distance > 1e-6);

  let held = attachments[index].heldRotation;
  var difference = multiply(attachments[index].rotation, vec4f(-held.xyz, held.w));
  difference *= select(-1.0, 1.0, difference.w >= 0.0);
  let sine = length(difference.xyz);
  let angle = 2.0 * atan2(sine, difference.w);
  let turned = min(max(attachments[index].turnRate, 0.2 * angle), angle);
  let around = select(vec3f(0.0), difference.xyz / max(sine, 1e-9) * turned, angle > 1e-6);

  attachments[index].heldOffset += step;
  attachments[index].heldRotation = turn(held, around);
  partVelocity[index] = rotate(orientation, step);
  partSpin[index] = rotate(orientation, around);
}

// Holds a body in place while it is parked or the window is elsewhere.
fn freezeBody(body: u32) {
  bodies[body].velocity = vec3f(0.0);
  bodies[body].spin = vec3f(0.0);
  for (var i = 0u; i < MAX_COLLIDERS; i++) {
    if (attachments[i].body == body + 1u) {
      attachments[i].climb = vec4f(0.0);
      attachments[i].rim = vec4f(0.0);
      colliders[i].velocity = vec3f(0.0);
      colliders[i].angularVelocity = vec3f(0.0);
    }
  }
}

// Whether the grid covers a body and everything around it that could hold it up.
fn isBodyCovered(position: vec3f) -> bool {
  let margin = vec3f(f32(2u * BLOCK_SIZE) + BODY_REACH / params.cellSize, 0.0, 0.0);
  return isCovered(cellAt(position - margin)) && isCovered(cellAt(position + margin)) &&
    isCovered(cellAt(position - margin.yyx)) && isCovered(cellAt(position + margin.yyx));
}

fn readBody(body: u32) {
  orientation = bodies[body].rotation;
  center = bodies[body].position + rotate(orientation, bodies[body].centerOfMass);
  velocity = bodies[body].velocity;
  spin = bodies[body].spin;
  weighBody(body);
}

fn moveBody(body: u32) {
  var force = bodies[body].push;
  var torque = bodies[body].twist;
  for (var n = 0u; n < partCount; n++) {
    let i = parts[n];
    force += forces[i];
    torque += torques[i] + cross(colliders[i].center - center, forces[i]);
    advancePart(i);
  }
  velocity += force * inverseMass + params.gravity;
  spin += applyInverseInertia(torque);

  standOnSoil();
  for (var round = 0; round < CONTACT_ROUNDS; round++) {
    for (var n = 0u; n < partCount; n++) {
      let i = parts[n];
      standOnGround(i);
    }
  }
  velocity *= min(1.0, MAX_BODY_SPEED / max(length(velocity), 1e-9));
  spin *= min(1.0, MAX_BODY_SPIN / max(length(spin), 1e-9));

  center += velocity;
  orientation = turn(orientation, spin);
  let position = center - rotate(orientation, bodies[body].centerOfMass);
  bodies[body].position = position;
  bodies[body].rotation = orientation;
  bodies[body].velocity = velocity;
  bodies[body].spin = spin;

  takePartsAlong(position);
}

// Follows its goal whatever is in the way.
fn guideBody(body: u32) {
  let goal = bodies[body].goal;
  let goalRotation = bodies[body].goalRotation;
  orientation = bodies[body].rotation;
  velocity = bodies[body].push + (goal - bodies[body].position) * CATCH_UP;
  let off = multiply(goalRotation, vec4f(-orientation.xyz, orientation.w));
  spin = bodies[body].twist + 2.0 * off.xyz * select(-1.0, 1.0, off.w >= 0.0) * CATCH_UP;
  for (var n = 0u; n < partCount; n++) {
    let i = parts[n];
    advancePart(i);
  }

  center = bodies[body].position + velocity;
  orientation = turn(orientation, spin);
  bodies[body].position = center;
  bodies[body].rotation = orientation;
  bodies[body].velocity = velocity;
  bodies[body].spin = spin;
  bodies[body].goal = goal + bodies[body].push;
  bodies[body].goalRotation = turn(goalRotation, bodies[body].twist);
  takePartsAlong(center);
}

fn takePartsAlong(position: vec3f) {
  for (var n = 0u; n < partCount; n++) {
    let i = parts[n];
    let place = position + rotate(orientation, attachments[i].heldOffset);
    colliders[i].center = place;
    colliders[i].rotation = multiply(orientation, attachments[i].heldRotation);
    colliders[i].velocity = velocity + cross(spin, place - center) + partVelocity[i];
    colliders[i].angularVelocity = spin + partSpin[i];
  }
}

// Bodies do not touch each other here, so each has its own workgroup. Finding what it stands on is work for
// all of its invocations. The first one does the rest, since every contact depends on those before.
@compute @workgroup_size(WORKERS)
fn main(@builtin(workgroup_id) id: vec3u, @builtin(local_invocation_index) invocation: u32) {
  let body = id.x;
  for (var i = 0u; i < MAX_COLLIDERS; i++) {
    if (attachments[i].body == body + 1u) {
      parts[partCount] = i;
      partCount++;
    }
  }
  let isFree = bodies[body].inverseMass > 0.0 && isBodyCovered(bodies[body].position);
  if (isFree) {
    readBody(body);
    prepareContacts(body, invocation);
  }
  // The others still read what the first one changes.
  storageBarrier();
  workgroupBarrier();
  if (invocation == 0u) {
    updateBody(body, isFree);
  }
  workgroupBarrier();
  if (isFree) {
    keepContacts(body, invocation);
  }
}

fn updateBody(body: u32, isFree: bool) {
  // The first one also measures the solids that belong to no body.
  let loose = select(body + 1u, 0u, body == 0u);
  for (var i = 0u; i < MAX_COLLIDERS; i++) {
    let owner = attachments[i].body;
    if (attachments[i].measured == 1u && (owner == body + 1u || owner == loose)) {
      forces[i] = takeForce(i);
      torques[i] = takeTorque(i) * colliders[i].radius;
    }
  }
  if (isFree) {
    moveBody(body);
  } else if (bodies[body].guided == 1u) {
    guideBody(body);
  } else {
    freezeBody(body);
  }
  let share = 1.0 - exp(-params.timeStep / LOAD_SECONDS);
  for (var i = 0u; i < MAX_COLLIDERS; i++) {
    let owner = attachments[i].body;
    if (attachments[i].measured == 1u && (owner == body + 1u || owner == loose)) {
      attachments[i].force += (forces[i] - attachments[i].force) * share;
      attachments[i].torque += (torques[i] - attachments[i].torque) * share;
    }
  }
}
