// Finds which particle is in front at each pixel, and how far away. Particles are quads that face the
// camera and that the fragment stage treats as spheres. Everything about color comes later, once per
// pixel, since many particles overlap.

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> particles: array<StoredParticle>;
@group(0) @binding(2) var<storage, read> visible: array<u32>;
@group(0) @binding(3) var<uniform> materials: array<Material, MAX_MATERIALS>;
@group(0) @binding(4) var<storage, read> colliders: array<Collider, MAX_COLLIDERS>;
@group(0) @binding(5) var<storage, read> bodies: array<Body>;

struct QuadVertex {
  @builtin(position) clip: vec4f,
  // -1 to 1 across the particle.
  @location(0) corner: vec2f,
  @location(1) @interpolate(flat) viewZ: f32,
  @location(2) @interpolate(flat) radius: f32,
  @location(3) @interpolate(flat) index: u32,
  // Grains across the particle. Negative for a loose one, which is not more than those.
  @location(4) @interpolate(flat) grains: f32,
}

struct SurfaceOutput {
  // From the camera plane, in metres.
  @location(0) distance: f32,
  // Index of the particle plus 1, or 0 for none.
  @location(1) particle: u32,
  @builtin(frag_depth) depth: f32,
}

// Below this density a particle is drawn as the few grains that it stands for.
const LOOSE_DENSITY = 0.4;
const MOST_GRAINS = 6.0;
const TURN = 6.2831853;
// How far in the edge of a particle is frayed, so that heaps do not look like they are made of beads.
// With more than 0.3, there would be gaps between particles at rest.
const FRAY = 0.26;

// Particles are larger than the steel of a bucket is thick. Those that touch it from the inside are
// drawn a little further in, or they would show on the outside.
fn insideWalls(position: vec3f) -> vec3f {
  var place = position;
  let radius = frame.particleRadius / frame.cellSize;
  for (var i = 0u; i < 4u && frame.thinWalls[i] > 0u; i++) {
    var collider = loadCollider(frame.thinWalls[i] - 1u);
    collider.center += collider.velocity * frame.lead;
    // Twice, for the corners.
    for (var turn = 0; turn < 2; turn++) {
      let surface = colliderSurface(collider, place);
      place += surface.normal * clamp(radius - surface.distance, 0.0, 2.0 * radius);
    }
  }
  return place;
}

// Swell only moves what is drawn, so what lies in a boat has to go up and down with it.
fn liftedWithBoats(position: vec3f) -> vec3f {
  for (var i = 0u; i < 4u && frame.thinWalls[i] > 0u; i++) {
    let slot = frame.thinWalls[i] - 1u;
    if (slot < FIRST_BORROWED) {
      continue;
    }
    let lift = bodies[MAX_BODIES + slot - FIRST_BORROWED].lift;
    let collider = loadCollider(slot);
    let offset = position - collider.center;
    let place = unrotate(collider.rotation, offset);
    // As high as anything can be heaped up.
    let reach = collider.extent + vec3f(0.5, collider.extent.z, 0.5);
    if (place.y > -collider.extent.y && all(abs(place) < reach)) {
      return position + vec3f(0.0, lift.x + dot(lift.yz, offset.xz), 0.0);
    }
  }
  return position;
}

@vertex
fn vertexMain(
  @builtin(vertex_index) vertex: u32,
  @builtin(instance_index) instance: u32,
) -> QuadVertex {
  let index = visible[instance];
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - 1.0;
  let ahead = particlePosition(index) + particleVelocity(index) * frame.lead;
  let position = liftedWithBoats(insideWalls(ahead));
  let center = (frame.view * vec4f(position * frame.cellSize + frame.tankMin, 1.0)).xyz;
  let radius = frame.particleRadius;
  let size = materials[particleKind(index) & 15u].grainSize;
  let pixels = radius * 0.5 * frame.resolution.y * frame.projection[1].y / max(-center.z, 1e-3);
  var grains = round(clamp(min(2.0 * radius / size, pixels), 2.0, 3.0 * MOST_GRAINS));
  if (particleDensity(index) < LOOSE_DENSITY) {
    grains = -clamp(round(0.5 * grains), 2.0, MOST_GRAINS);
  }
  // Leaves room to turn the square that loose grains are in.
  let reach = corner * select(1.0, sqrt(2.0), grains < 0.0);
  let clip = frame.projection * vec4f(center + vec3f(reach * radius, 0.0), 1.0);
  return QuadVertex(clip, reach, center.z, radius, index, grains);
}

fn turn(v: vec2f, angle: f32) -> vec2f {
  let c = cos(angle);
  let s = sin(angle);
  return vec2f(c * v.x - s * v.y, s * v.x + c * v.y);
}

@fragment
fn fragmentMain(in: QuadVertex) -> SurfaceOutput {
  var place = in.corner;
  var size = 1.0;
  if (in.grains < 0.0) {
    let across = -in.grains;
    let seed = particleKind(in.index) >> 4u;
    let turned = turn(in.corner, random(vec3u(seed, 1u, 2u)).x * TURN);
    if (any(abs(turned) >= vec2f(1.0))) {
      discard;
    }
    let scaled = (turned * 0.5 + 0.5) * across;
    let cell = floor(scaled);
    let chance = random(vec3u(vec2u(cell), seed));
    let radius = 0.26 + 0.24 * chance.z;
    // Not all of the same size, and never cut off by the edge of the cell.
    place = (scaled - cell - mix(vec2f(radius), vec2f(1.0 - radius), chance.xy)) / radius;
    size = 2.0 * radius / across;
    // Chips off the round, to get the corners of broken soil and stone.
    let cuts = random(vec3u(vec2u(cell), seed + 4096u));
    for (var i = 0u; i < 3u; i++) {
      let side = turn(vec2f(1.0, 0.0), (f32(i) + 0.8 * cuts[i]) * TURN / 3.0);
      if (dot(place, side) > 0.45 + 0.35 * cuts[(i + 1u) % 3u]) {
        discard;
      }
    }
  }
  let squared = dot(place, place);
  if (squared > 1.0) {
    discard;
  }
  if (in.grains > 0.0 && squared > 1.0 - FRAY) {
    let cell = vec2u((in.corner * 0.5 + 0.5) * in.grains);
    if (squared > 1.0 - FRAY * random(vec3u(cell, particleKind(in.index) >> 4u)).x) {
      discard;
    }
  }
  let viewZ = in.viewZ + sqrt(1.0 - squared) * size * in.radius;
  let clip = frame.projection * vec4f(0.0, 0.0, viewZ, 1.0);
  return SurfaceOutput(-viewZ, in.index + 1u, clip.z / clip.w);
}
