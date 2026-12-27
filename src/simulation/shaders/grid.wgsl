// Where cells and blocks of cells are in their buffers.

const ASLEEP = 0u;
// Next to moving material: still pushes on it, but does not move itself.
const BORDER = 1u;
const AWAKE = 2u;

fn cellIndex(cell: vec3u) -> u32 {
  return cell.x + params.gridSize.x * (cell.y + params.gridSize.y * cell.z);
}

fn cellAt(position: vec3f) -> vec3u {
  return min(vec3u(max(position, vec3f(0.0))), params.gridSize - 1u);
}

fn blockIndex(block: vec3u) -> u32 {
  return block.x + params.blockCount.x * (block.y + params.blockCount.y * block.z);
}

fn blockOf(cell: vec3u) -> u32 {
  return blockIndex(cell / BLOCK_SIZE);
}
