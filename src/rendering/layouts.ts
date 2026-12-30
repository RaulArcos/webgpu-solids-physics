import { defineStruct } from '../gpu/struct';

/** Per-frame values shared by every render pass. World space, in metres. */
export const FrameLayout = defineStruct('Frame', {
  view: 'mat4x4f',
  projection: 'mat4x4f',
  cameraPosition: 'vec3f',
  particleRadius: 'f32',
  cameraForward: 'vec3f',
  /** Particle positions are in cells. This and tankMin take them to world space. */
  cellSize: 'f32',
  cameraRight: 'vec3f',
  /** Substeps to draw the particles ahead of the solver, 0 to 1. */
  lead: 'f32',
  cameraUp: 'vec3f',
  /** 1 if there is solid ground under the particles. */
  hasGround: 'u32',
  tankMin: 'vec3f',
  tileSize: 'f32',
  tankMax: 'vec3f',
  floorThickness: 'f32',
  floorColor: 'vec3f',
  /** Strength of the visible grains, 1 is normal. */
  grain: 'f32',
  /** Alpha is 0 for a transparent canvas. */
  background: 'vec4f',
  resolution: 'vec2f',
  /** m/s in one cell per substep. */
  speedUnit: 'f32',
  /** Colliders with thin walls, as their slot plus 1, or 0 for none. */
  thinWalls: 'vec4u',
  /** What the grid covers, which is all of the tank unless it is a window onto it. */
  windowMin: 'vec2f',
  windowMax: 'vec2f',
  /** Cells of the grid along x and z. */
  gridSize: 'vec2u',
  isWindowed: 'u32',
  /** Metres from the camera up to which loose particles are drawn in pieces. */
  splitReach: 'f32',
});
