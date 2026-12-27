export { createSolids, type FrameCallback, type Solids, type SolidsOptions } from './solids';
export { SolidsError, type SolidsErrorCode } from './errors';
export type { InteractionOptions } from './interaction/pointer-controls';
export { rotateVector, rotationAround, type Quaternion } from './math/quaternion';
export type { Vec3 } from './math/vec3';
export type { AutoResolution, PerformanceOptions, PerformancePreset } from './performance';
export type { DetailOptions, PileOptions, SolidsEmitter } from './pile';
export type { AppearanceOptions } from './rendering/appearance';
export type { CameraOptions, OrbitCamera } from './rendering/orbit-camera';
export type { BoxCollider, Collider, SphereCollider } from './simulation/collider';
export type { Quality, TankSize } from './simulation/config';
export type { Emitter } from './simulation/emitter';
export {
  MATERIALS,
  type Material,
  type MaterialName,
  type MaterialOptions,
} from './simulation/material';
export type { Box, BoxFill, Fill, Focus, Height, TerrainFill } from './simulation/seeding';
