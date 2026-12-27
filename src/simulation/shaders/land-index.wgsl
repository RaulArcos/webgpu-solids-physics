fn landIndex(column: vec2u) -> u32 {
  return column.x + params.worldSize.x * column.y;
}
