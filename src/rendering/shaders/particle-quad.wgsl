// Draws each particle as a camera-facing quad that the fragment stage treats as a sphere.

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> particles: array<StoredParticle>;
@group(0) @binding(2) var<storage, read> visible: array<u32>;
@group(0) @binding(3) var<uniform> materials: array<Material, MAX_MATERIALS>;

struct QuadVertex {
  @builtin(position) clip: vec4f,
  // -1 to 1 across the quad.
  @location(0) corner: vec2f,
  @location(1) viewCenter: vec3f,
  @location(2) @interpolate(flat) radius: f32,
  // Material in the lowest 4 bits, random above.
  @location(3) @interpolate(flat) kind: u32,
  @location(4) @interpolate(flat) wetness: f32,
}

struct SurfaceOutput {
  // From the camera plane, in metres.
  @location(0) distance: f32,
  // Square root of the color, and the wetness in alpha.
  @location(1) albedo: vec4f,
  @builtin(frag_depth) depth: f32,
}

// Loose grains are drawn smaller than particles that are part of a pile.
const LOOSE_SCALE = 0.5;

@vertex
fn vertexMain(
  @builtin(vertex_index) vertex: u32,
  @builtin(instance_index) instance: u32,
) -> QuadVertex {
  let index = visible[instance];
  let corner = vec2f(f32(vertex & 1u), f32(vertex >> 1u)) * 2.0 - 1.0;
  let position = particlePosition(index) + particleVelocity(index) * frame.lead;
  let center = (frame.view * vec4f(position * frame.cellSize + frame.tankMin, 1.0)).xyz;
  let crowding = smoothstep(0.1, 0.6, particleDensity(index));
  let radius = frame.particleRadius * mix(LOOSE_SCALE, 1.0, crowding);
  let clip = frame.projection * vec4f(center + vec3f(corner * radius, 0.0), 1.0);
  return QuadVertex(clip, corner, center, radius, particleKind(index), particleWetness(index));
}

@fragment
fn fragmentMain(in: QuadVertex) -> SurfaceOutput {
  let squared = dot(in.corner, in.corner);
  if (squared > 1.0) {
    discard;
  }
  let local = vec3f(in.corner, sqrt(1.0 - squared)) * in.radius;
  let viewZ = in.viewCenter.z + local.z;
  let clip = frame.projection * vec4f(0.0, 0.0, viewZ, 1.0);

  // The grains are fixed to the particle and not to the camera.
  let turned = transpose(mat3x3f(frame.view[0].xyz, frame.view[1].xyz, frame.view[2].xyz)) * local;
  let pixel = -viewZ * 2.0 / (frame.projection[1].y * frame.resolution.y);
  let color = grainColor(materials[in.kind & 15u], turned, in.kind >> 4u, pixel);
  return SurfaceOutput(-viewZ, vec4f(sqrt(color), clamp(in.wetness, 0.0, 1.0)), clip.z / clip.w);
}
