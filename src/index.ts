export { createSolids, type FrameCallback, type Solids, type SolidsOptions } from './solids';
export { SolidsError, type SolidsErrorCode } from './errors';
export type { InteractionOptions } from './interaction/pointer-controls';
export {
  multiply as combineRotations,
  rotateVector,
  rotationAround,
  type Quaternion,
} from './math/quaternion';
export type { Vec3 } from './math/vec3';
export type { AutoResolution, PerformanceOptions, PerformancePreset } from './performance';
export type { DetailOptions, PileOptions, SolidsEmitter } from './pile';
export type { AppearanceOptions } from './rendering/appearance';
export type { Mesh, Model } from './rendering/model';
export type { CameraOptions, Eye, OrbitCamera } from './rendering/orbit-camera';
export { compoundMass, type Body, type CompoundMass, type Load } from './simulation/body';
export { BUCKET_PROFILE } from './simulation/collider';
export type {
  BucketCollider,
  BoxCollider,
  Collider,
  ContainerCollider,
  SphereCollider,
  TrackCollider,
  Suspension,
  Lugs,
  Engine,
  WheelState,
} from './simulation/collider';
export type { Quality, TankSize } from './simulation/config';
export type { Emitter } from './simulation/emitter';
export {
  MATERIALS,
  type Material,
  type MaterialName,
  type MaterialOptions,
} from './simulation/material';
export type { Motion, Pose } from './simulation/pose';
export type { Box, BoxFill, Fill, Focus, Height, TerrainFill } from './simulation/seeding';
