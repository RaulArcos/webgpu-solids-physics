// Step 1 of 4: every particle adds its mass, momentum and internal forces to nearby grid nodes.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> particles: array<StoredParticle>;
@group(0) @binding(2) var<storage, read_write> accumulator: array<AccumulatorCell>;
@group(0) @binding(3) var<storage, read> blockStates: array<u32>;
@group(0) @binding(4) var<uniform> materials: array<Material, MAX_MATERIALS>;
@group(0) @binding(5) var<storage, read> activeGroups: array<u32>;

// Without the list, all particles have their turn.
override usesList: bool = false;

// Resists only compression and expansion. It stops a pile from ringing like a spring, and leaves
// sliding to friction.
const BULK_VISCOSITY = 0.12;

// Particles that are next to each other in memory mostly share a block. They add up what they give
// to the nodes around it in here first, since many of them writing to the same place in a buffer
// have to wait for each other.
override usesTile: bool = false;
const TILE = BLOCK_SIZE + 2u;
const TILE_NODES = TILE * TILE * TILE;
var<workgroup> tile: array<array<atomic<i32>, 4>, TILE_NODES>;
var<workgroup> tileBlock: vec3u;

@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) local: u32) {
  var first = group.x;
  if (usesList) {
    first = activeGroups[first];
  }
  first *= 64u;
  if (!usesTile) {
    scatter(first + local, vec3u(0u));
    return;
  }
  if (local == 0u) {
    let middle = min(first + 32u, params.particleCount - 1u);
    tileBlock = cellAt(particlePosition(middle)) / BLOCK_SIZE;
  }
  let block = workgroupUniformLoad(&tileBlock);
  scatter(first + local, block);
  workgroupBarrier();
  for (var i = local; i < TILE_NODES; i += 64u) {
    let mass = atomicLoad(&tile[i][3]);
    if (mass == 0) {
      continue;
    }
    let place = vec3u(i % TILE, (i / TILE) % TILE, i / (TILE * TILE));
    let node = nodeAt(vec3i(block * BLOCK_SIZE + place) - 1).index;
    atomicAdd(&accumulator[node].momentumX, atomicLoad(&tile[i][0]));
    atomicAdd(&accumulator[node].momentumY, atomicLoad(&tile[i][1]));
    atomicAdd(&accumulator[node].momentumZ, atomicLoad(&tile[i][2]));
    atomicAdd(&accumulator[node].mass, mass);
  }
}

fn scatter(index: u32, block: vec3u) {
  if (index >= params.particleCount) {
    return;
  }
  let cell = cellAt(particlePosition(index));
  let state = blockStates[blockOf(cell)];
  if (state == ASLEEP || !isCovered(cell)) {
    return;
  }
  let particle = loadParticle(index);
  let material = materials[particle.kind & 15u];

  // Hooke's law on the logarithmic strain, with both Lamé constants equal. Per unit of density.
  let shearModulus = SHEAR_SHARE * params.stiffness;
  let s = particle.shear;
  let strain = mat3x3f(
    particle.strain.x, s.x, s.y,
    s.x, particle.strain.y, s.z,
    s.y, s.z, particle.strain.z,
  );
  let volumeStrain = dot(particle.strain, vec3f(1.0));
  let identity = mat3x3f(1, 0, 0, 0, 1, 0, 0, 0, 1);
  var affine = mat3x3f(particle.affineX, particle.affineY, particle.affineZ);
  var velocity = particle.velocity;
  if (state == BORDER) {
    affine = mat3x3f();
    velocity = vec3f(0.0);
  }
  let divergence = affine[0].x + affine[1].y + affine[2].z;
  let damping = select(0.0, BULK_VISCOSITY * divergence, volumeStrain < 0.0);
  let stress = strain * (2.0 * shearModulus) + identity * (shearModulus * volumeStrain + damping) +
    (affine + transpose(affine)) * material.viscosity;

  // MLS-MPM: the stress term joins the affine velocity, so one matrix carries both.
  // The 4 is the inverse inertia of the quadratic kernel.
  let affineMomentum = affine - stress * 4.0;

  let kernel = kernelAt(particle.position);
  let inTile = usesTile && all(cell / BLOCK_SIZE == block);
  let corner = kernel.base - vec3i(block * BLOCK_SIZE) + 1;
  for (var z = 0; z < 3; z++) {
    for (var y = 0; y < 3; y++) {
      for (var x = 0; x < 3; x++) {
        let mass = material.density * kernel.weights[x].x * kernel.weights[y].y * kernel.weights[z].z;
        let toNode = vec3f(vec3i(x, y, z) - 1) - kernel.fraction;
        let node = nodeAt(kernel.base + vec3i(x, y, z));
        let momentum = mass * node.mirror * (velocity + affineMomentum * toNode);
        if (inTile) {
          let place = vec3u(corner + vec3i(x, y, z));
          let i = place.x + TILE * (place.y + TILE * place.z);
          atomicAdd(&tile[i][0], toFixed(momentum.x));
          atomicAdd(&tile[i][1], toFixed(momentum.y));
          atomicAdd(&tile[i][2], toFixed(momentum.z));
          atomicAdd(&tile[i][3], toFixed(mass));
          continue;
        }
        atomicAdd(&accumulator[node.index].momentumX, toFixed(momentum.x));
        atomicAdd(&accumulator[node.index].momentumY, toFixed(momentum.y));
        atomicAdd(&accumulator[node.index].momentumZ, toFixed(momentum.z));
        atomicAdd(&accumulator[node.index].mass, toFixed(mass));
      }
    }
  }
}
