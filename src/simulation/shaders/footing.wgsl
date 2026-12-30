// The soil that a machine drives on, one entry for every column of cells.
struct Footing {
  // Cells above the floor, or 0 where nothing is known.
  height: f32,
  // How far something has pressed it down since then, or UNPRESSED.
  pressed: f32,
  // Material in the lowest 8 bits, then 8 for its wetness.
  soil: u32,
  // Cells by which wheels have pressed it together already.
  packed: f32,
}

// Metres that loose soil has to be pressed together before it bears all it can.
const COMPACTION = 0.12;
const UNPRESSED = 1e6;
// How far from its origin a machine can touch the ground, in metres.
const FOOTING_REACH = 4.5;

fn kindOf(soil: u32) -> u32 {
  return soil & 15u;
}

fn wetnessOf(soil: u32) -> f32 {
  return f32((soil >> 8u) & 0xffu) / 255.0;
}

fn isNearMachine(place: vec2f) -> bool {
  for (var i = 0u; i < MAX_BODIES; i++) {
    if (bodies[i].inverseMass > 0.0 &&
      distance(place, bodies[i].position.xz) * params.cellSize < FOOTING_REACH) {
      return true;
    }
  }
  return false;
}
