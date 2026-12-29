// Survey, part 3: writes down what changed, and decides which ground is loose from now on.

@group(0) @binding(0) var<uniform> params: SimulationParams;
@group(0) @binding(1) var<uniform> area: Land;
@group(0) @binding(2) var<storage, read> sums: array<u32>;
@group(0) @binding(3) var<storage, read> measured: array<vec2f>;
@group(0) @binding(4) var<storage, read_write> land: array<LandColumn>;
@group(0) @binding(5) var<storage, read_write> ground: array<vec2f>;
// Height of the surface, or -1 where the grains themselves are drawn, and of what machines stand on.
@group(0) @binding(6) var<storage, read_write> cover: array<vec2f>;
@group(0) @binding(7) var<storage, read_write> grid: array<vec4f>;
@group(0) @binding(8) var<storage, read> waterGrid: array<vec4f>;
@group(0) @binding(9) var<storage, read_write> restlessness: array<u32>;

// Cells by which the surface has to differ, on average around a column or in it alone. Less is just the
// unevenness of the grains.
const NOTICEABLE = 0.3;
const NOTICEABLE_ALONE = 0.9;
// Blocks that stay firm along the sides of the window, where nothing moves.
const FIRM_BLOCKS = 3.0;

fn isDisturbed(stored: vec2u) -> bool {
  let size = params.gridSize.xz;
  var total = 0.0;
  for (var i = 0u; i < 25u; i++) {
    let other = (stored + size + vec2u(i % 5u, i / 5u) - 2u) % size;
    total += measured[other.x + size.x * other.y].y;
  }
  return abs(total) > 25.0 * NOTICEABLE || abs(measured[stored.x + size.x * stored.y].y) > NOTICEABLE_ALONE;
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (id.x >= arrayLength(&measured)) {
    return;
  }
  let size = params.gridSize;
  let stored = vec3u(id.x % size.x, 0u, id.x / size.x);
  let column = cellStoredAt(stored).xz;
  let index = landIndex(column);
  var height = land[index].height;
  var layers = land[index].layers;
  var state = land[index].state;
  let bed = bedOf(layers);
  let wasLoose = (state & LOOSE) != 0u;

  // The most common of what is not the soil that was always here.
  let soil = soilOf(layers);
  var other = 0.0;
  var most = 0u;
  var top = topOf(layers);
  for (var kind = 0u; kind < 8u; kind++) {
    let amount = sums[id.x * SUM_WORDS + 2u + kind];
    if (kind == soil) {
      continue;
    }
    other += f32(amount) / SUM_SCALE;
    if (amount > most) {
      most = amount;
      top = kind;
    }
  }
  var crust = crustOf(state);
  if (wasLoose) {
    if ((state & STIRRED) != 0u && ((state & CHANGED) != 0u || isDisturbed(stored.xz))) {
      state |= CHANGED | BARE;
      height = max(measured[id.x].x, bed);
    }
    if ((state & CHANGED) != 0u) {
      crust = min(other, height - bed);
    }
  } else {
    let strays = f32(sums[id.x * SUM_WORDS + 1u]) / SUM_SCALE;
    if (strays > 0.0) {
      height += strays;
      crust += other;
      state = select(state, state | BARE, strays > 0.1);
    }
  }
  layers = (layers & ~(15u << 20u)) | (top << 20u);
  state = (state & ~(0xff00u | STIRRED)) | (min(u32(round(crust * 8.0)), 255u) << 8u);

  // Less than a cell below the sea there may be no particles, so a beach stays as it was. Otherwise the
  // waterline would jump wherever the window gets to it.
  if (height >= area.seaLevel) {
    state &= ~WET;
  } else if (height < area.seaLevel - 1.0) {
    // Hollows stay dry until water gets in.
    let middle = u32(max(mix(height, area.seaLevel, 0.3), height + 0.7));
    let water = waterGrid[stored.x + size.x * (middle + size.y * stored.z)].w;
    state = select(state, state | WET, water > 0.5 * PARTICLES_PER_CELL);
  }

  // Whole blocks, since those fall asleep together.
  let middle = (vec2f(column / BLOCK_SIZE) + 0.5) * f32(BLOCK_SIZE);
  let away = abs(middle - area.focus);
  let fromSide = min(
    middle - vec2f(max(params.windowOrigin.xz, area.nextOrigin.xz)),
    vec2f(min(params.windowOrigin.xz, area.nextOrigin.xz) + size.xz) - middle,
  );
  // Just before the window moves, no more of it comes loose, and what is about to leave settles.
  let isLeaving = any(params.windowOrigin != area.nextOrigin);
  let isLoose = max(away.x, away.y) < select(area.reach, area.release, wasLoose) &&
    min(fromSide.x, fromSide.y) > FIRM_BLOCKS * f32(BLOCK_SIZE) && (wasLoose || !isLeaving);
  if (isLoose != wasLoose) {
    state = select(state & ~(LOOSE | SEED | CHANGED), (state | LOOSE | SEED) & ~CHANGED, isLoose);
    for (var y = 0u; y < size.y; y++) {
      grid[stored.x + size.x * (y + size.y * stored.z)] = vec4f(0.0);
    }
    if (all(column % BLOCK_SIZE == vec2u(0u))) {
      for (var y = 0u; y < params.blockCount.y; y++) {
        restlessness[blockIndex(vec3u(stored.x / BLOCK_SIZE, y, stored.z / BLOCK_SIZE))] = ENTERING * 2u;
      }
    }
  }
  land[index].height = height;
  land[index].layers = layers;
  land[index].state = state;
  ground[id.x] = vec2f(select(height, bed, isLoose), f32(soil));
  cover[id.x] = vec2f(
    select(height, -1.0, (state & CHANGED) != 0u),
    select(height, max(height - area.give, bed), isLoose),
  );
}
