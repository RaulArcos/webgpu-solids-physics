// Lists the groups of 64 particles, side by side in memory, in which any is awake. Whole groups keep
// the order that sorting gave them, which matters more than leaving out a few more particles.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<storage, read> particles: array<StoredParticle>;
@group(0) @binding(2) var<storage, read> blockStates: array<u32>;
@group(0) @binding(3) var<storage, read_write> list: array<u32>;
@group(0) @binding(4) var<storage, read_write> work: ActiveWork;

var<workgroup> isAwake: atomic<u32>;

@compute @workgroup_size(64)
fn main(
  @builtin(global_invocation_id) id: vec3u,
  @builtin(local_invocation_index) local: u32,
  @builtin(workgroup_id) group: vec3u,
) {
  if (id.x < params.particleCount) {
    let cell = cellAt(particlePosition(id.x));
    if (blockStates[blockOf(cell)] != ASLEEP && isCovered(cell)) {
      atomicStore(&isAwake, 1u);
    }
  }
  workgroupBarrier();
  if (local == 0u && atomicLoad(&isAwake) == 1u) {
    list[atomicAdd(&work.particles, 1u)] = group.x;
  }
}
