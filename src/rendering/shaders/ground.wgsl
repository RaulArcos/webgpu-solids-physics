// The solid ground under the particles. Needs `ground`, with heights in cells.

fn groundHeight(point: vec2f, gridSize: vec2f) -> f32 {
  let p = clamp((point - frame.tankMin.xz) / frame.cellSize - 0.5, vec2f(0.0), gridSize - 1.0);
  let low = vec2u(p);
  let high = min(low + 1u, vec2u(gridSize) - 1u);
  let f = p - vec2f(low);
  let width = u32(gridSize.x);
  return frame.cellSize * mix(
    mix(ground[low.x + width * low.y].x, ground[high.x + width * low.y].x, f.x),
    mix(ground[low.x + width * high.y].x, ground[high.x + width * high.y].x, f.x),
    f.y,
  );
}

fn gridSizeAcross() -> vec2f {
  return round((frame.tankMax.xz - frame.tankMin.xz) / frame.cellSize);
}
