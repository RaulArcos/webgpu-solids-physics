// Footing, part 1: the highest grain of every column near a machine tells what it drives on.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> particles: array<StoredParticle>;
@group(0) @binding(2) var<storage, read> bodies: array<Body, MAX_BODIES>;
// Height in the upper half, so that the largest value belongs to the highest grain.
@group(0) @binding(3) var<storage, read_write> tops: array<atomic<u32>>;

// Metres above the wheels. Higher grains are on board of the machine.
const HEADROOM = 0.6;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= params.particleCount) {
    return;
  }
  let position = particlePosition(id.x);
  if (LIVING && position.x <= 0.0) {
    return;
  }
  for (var i = 0u; i < MAX_BODIES; i++) {
    if (bodies[i].inverseMass <= 0.0) {
      continue;
    }
    let offset = position - bodies[i].position;
    if (length(offset.xz) * params.cellSize > FOOTING_REACH || offset.y * params.cellSize > HEADROOM) {
      continue;
    }
    let cell = cellAt(position);
    if (isCovered(cell)) {
      let height = u32(clamp(position.y * 512.0, 0.0, 65535.0));
      let wetness = u32(round(clamp(particleWetness(id.x), 0.0, 1.0) * 255.0));
      atomicMax(&tops[columnIndex(cell.xz)], (height << 16u) | (wetness << 8u) | (particleKind(id.x) & 15u));
    }
    return;
  }
}
