// Prefix sum, going up: replaces each run of 64 numbers by their running total, without the number
// itself, and passes the total of the run to the next level.

@group(0) @binding(0) var<storage, read_write> values: array<u32>;
@group(0) @binding(1) var<storage, read_write> totals: array<u32>;

const RUN = 64u;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let start = id.x * RUN;
  if (start >= arrayLength(&values)) {
    return;
  }
  let end = min(start + RUN, arrayLength(&values));
  var total = 0u;
  for (var i = start; i < end; i++) {
    let value = values[i];
    values[i] = total;
    total += value;
  }
  totals[id.x] = total;
}
