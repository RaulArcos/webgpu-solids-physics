import { defineStruct, loadFunction, storeFunction } from '../gpu/struct';
import { BUCKET_PROFILE } from './collider';
import packedParticleWgsl from './shaders/packed-particle.wgsl?raw';

/**
 * Inside the solver, lengths are measured in grid cells and time in substeps. That makes the cell
 * size and the timestep both equal to 1, so they drop out of the shader code. Mass is measured in
 * particles of water, the unit of webgpu-water-physics, so forces between the two just add up.
 */
export const SimulationParams = defineStruct('SimulationParams', {
  gridSize: 'vec3u',
  particleCount: 'u32',
  gravity: 'vec3f',
  /** P-wave modulus per unit of density. */
  stiffness: 'f32',
  stirOrigin: 'vec3f',
  stirRadius: 'f32',
  stirDirection: 'vec3f',
  /** How much of the stir velocity is applied each substep, 0 to 1. */
  stirStrength: 'f32',
  stirVelocity: 'vec3f',
  /** Seconds in one substep and metres in one cell, for the few effects that need real units. */
  timeStep: 'f32',
  cellSize: 'f32',
  isLooped: 'u32',
  /** 1 if grains stick to the tank floor, 0 if they slide on it. */
  isFloorRough: 'u32',
  /** Coulomb friction between grains and colliders. */
  colliderFriction: 'f32',
  /** Blocks of `BLOCK_SIZE` cells on each axis. */
  blockCount: 'vec3u',
  /** Speed below which material counts as resting. */
  sleepSpeed: 'f32',
  /** Share of its speed that nearly resting material loses per substep. */
  settling: 'f32',
  /** Checks without movement before a block falls asleep. */
  sleepDelay: 'u32',
  /** Share of a grain's water that dries per substep. */
  drying: 'f32',
  /** How fast water and grains approach each other's speed, per substep. */
  drag: 'f32',
  /** Speed of water that wakes up resting grains, in substeps of the water. */
  erosionSpeed: 'f32',
  /** Size of the whole tank in cells. The same as the grid unless that is only a window onto it. */
  worldSize: 'vec3u',
  /** Lowest cell of the tank that the grid covers, now and before the window moved. */
  windowOrigin: 'vec3u',
  previousOrigin: 'vec3u',
  /** Cells from the corner that the other engine counts from to that of the tank. */
  borrowedShift: 'vec3f',
  /** Slots of colliders up to the last one in use: from 0, and from `FIRST_BORROWED`. */
  ownColliders: 'u32',
  borrowedColliders: 'u32',
});

/** A particle at full precision. `packed-particle.wgsl` has the small version. */
export const ParticleLayout = defineStruct('Particle', {
  position: 'vec3f',
  /** Relative to the material at rest. */
  density: 'f32',
  velocity: 'vec3f',
  /** Log volume that the grains have moved apart. They only push again once it is used up. */
  looseness: 'f32',
  /** Elastic log strain: the diagonal, then xy, xz and yz. */
  strain: 'vec3f',
  /** Water around the grains, from 0 to 1. */
  wetness: 'f32',
  shear: 'vec3f',
  /** What is left of the cohesion, from 0 to 1. */
  bond: 'f32',
  /** Columns of the local velocity gradient (the APIC "C" matrix). */
  affineX: 'vec3f',
  /** Material in the lowest 4 bits, and a random number that never changes above. */
  kind: 'u32',
  affineY: 'vec3f',
  affineZ: 'vec3f',
});

export interface ParticleFormat {
  /** The buffer holds one row of every particle, then the next row of every particle, and so on. */
  readonly rows: number;
  readonly rowWords: number;
  /** Words from the start of a particle, as if its rows followed each other. */
  readonly offsets: {
    readonly velocity: number;
    readonly strain: number;
    readonly wetness: number;
    readonly density: number;
  };
}

const FULL_PARTICLES: ParticleFormat = {
  rows: 1,
  rowWords: ParticleLayout.size / 4,
  offsets: {
    velocity: ParticleLayout.offsets.velocity / 4,
    strain: ParticleLayout.offsets.strain / 4,
    wetness: ParticleLayout.offsets.wetness / 4,
    density: ParticleLayout.offsets.density / 4,
  },
};

/** See packed-particle.wgsl. */
const PACKED_PARTICLES: ParticleFormat = {
  rows: 5,
  rowWords: 4,
  offsets: { velocity: 4, strain: 8, wetness: 15, density: 7 },
};

export const particleFormat = (packed: boolean): ParticleFormat =>
  packed ? PACKED_PARTICLES : FULL_PARTICLES;

/** Where a word of a particle is in a buffer with room for `capacity` of them. */
export function particleWord(
  { rowWords }: ParticleFormat,
  capacity: number,
  index: number,
  word: number,
): number {
  const row = Math.floor(word / rowWords);
  return (row * capacity + index) * rowWords + (word % rowWords);
}

export const MAX_MATERIALS = 8;

export const MaterialLayout = defineStruct('Material', {
  color: 'vec3f',
  /** Of the drawn grains, in metres. */
  grainSize: 'f32',
  /** Relative to water. */
  density: 'f32',
  frictionSlope: 'f32',
  /** Volume strain that dry and damp cohesion can hold. */
  tension: 'f32',
  dampTension: 'f32',
  brittleness: 'f32',
  healing: 'f32',
  viscosity: 'f32',
  variation: 'f32',
  /** 0 stays bent, 1 swings back. */
  springiness: 'f32',
  /** What wheels feel: momentum per substep and square cell that dry and damp cohesion holds. */
  cohesion: 'f32',
  dampCohesion: 'f32',
  /** Tangent of the angle of friction. */
  slope: 'f32',
  /** Load that the soil bears: for its cohesion, for each cell of depth and for each cell of width. */
  bearing: 'vec3f',
});

/** The same as in webgpu-water-physics, so both engines can use one buffer. */
export const ColliderLayout = defineStruct('Collider', {
  center: 'vec3f',
  /** One of `SHAPE_IDS`, or 0 for an unused slot. */
  shape: 'u32',
  /** Half the size on each axis. */
  extent: 'vec3f',
  /** Radius of a sphere around the whole solid. */
  radius: 'f32',
  velocity: 'vec3f',
  /** 0 for solids that the material cannot move. */
  inverseMass: 'f32',
  /** Radians per substep. */
  angularVelocity: 'vec3f',
  rotation: 'vec4f',
  /** Around the solid's own axes. */
  inverseInertia: 'vec3f',
  /** Momentum added each substep by the user's `force` and `torque`. */
  push: 'vec3f',
  twist: 'vec3f',
});

/**
 * What some colliders have on top of `ColliderLayout`, which has to stay the same as in the water
 * engine: the body they belong to, a belt, their own friction, and the load on them.
 */
export const AttachmentLayout = defineStruct('Attachment', {
  /** Where the part should be, relative to its body. */
  offset: 'vec3f',
  /** Index of the body plus 1, or 0 for none. */
  body: 'u32',
  rotation: 'vec4f',
  /** 0 to use that of the simulation. */
  friction: 'f32',
  /** Speed of the belt around the solid. */
  belt: 'f32',
  /** 1 to keep track of the load. */
  measured: 'u32',
  /** Above 0 to touch only the firm ground below the loose one. 1 to feel no grains from below. */
  digs: 'f32',
  /** 1 for wheels and tracks of a machine, which the soil carries as in stand-on-soil.wgsl. */
  rolls: 'u32',
  /** Middles of the wheels along the part, in cells, and how many there are. None for a track. */
  axles: 'vec4f',
  axleCount: 'u32',
  /** Radians that each of them is turned to the left. */
  steering: 'vec4f',
  /** 1 if the wheels are on springs, see roll-on-wheels.wgsl. All that follows is for each of the axles. */
  isSprung: 'u32',
  /** Momentum per substep that a spring gives at rest, more for every cell, and per cell per substep. */
  springLoad: 'vec4f',
  springRate: 'vec4f',
  damping: 'vec4f',
  /** Cells that a wheel can go down and up. */
  droop: 'f32',
  bump: 'f32',
  /** Mass of a wheel, which also has to be sped up at the rim. */
  wheelMass: 'f32',
  /** Momentum per substep at the rim. */
  drive: 'vec4f',
  brakes: 'vec4f',
  /** Speeds from which the engine has less force, and none. */
  fullSpeed: 'f32',
  topSpeed: 'f32',
  /** Cells and radians per substep on the way to the new place. */
  moveRate: 'f32',
  turnRate: 'f32',
  /** From here on the GPU decides: where the part is by now. */
  heldOffset: 'vec3f',
  heldRotation: 'vec4f',
  force: 'vec3f',
  torque: 'vec3f',
  /** Cells that each wheel is above its place at rest, and its speed upwards through the world. */
  rise: 'vec4f',
  climb: 'vec4f',
  /** Speed at the rim, and what the brakes and the springs gave in the last substep. */
  rim: 'vec4f',
  held: 'vec4f',
  sprung: 'vec4f',
});

export const BodyLayout = defineStruct('Body', {
  position: 'vec3f',
  rotation: 'vec4f',
  /** Of the centre of mass. */
  velocity: 'vec3f',
  spin: 'vec3f',
  /** From here on the CPU decides. */
  centerOfMass: 'vec3f',
  inverseMass: 'f32',
  inverseInertia: 'mat3x3f',
  push: 'vec3f',
  twist: 'vec3f',
  /** 1 to follow the goal, which itself moves by `push` and turns by `twist` in each substep. */
  guided: 'u32',
  goal: 'vec3f',
  goalRotation: 'vec4f',
  /** Waves that only what is drawn moves with: their height in cells and their slope along x and z. */
  lift: 'vec3f',
});

/** Wheels in a row that a track can stand for. */
export const MAX_AXLES = 4;

/** A place where a wheel or track touches the soil. */
export const ContactLayout = defineStruct('Contact', {
  /** From the centre of mass. */
  arm: 'vec3f',
  /** Out of the ground. */
  normal: 'vec3f',
  /** Most momentum per substep that the soil can give, or 0 without contact. */
  limit: 'f32',
  /** What it gives: out of the ground, and sideways. */
  drag: 'vec3f',
  push: 'f32',
  /** Most that it gives sideways: the part that is cohesion, and for every bit of `push`. */
  hold: 'f32',
  slope: 'f32',
  /** Speed of the wheel or the belt over the ground if it does not slip, backwards. 1 for wheels on springs. */
  belt: 'vec3f',
  /** Speed at which it is pushed out of the ground. */
  rebound: 'f32',
});

export const MAX_BODIES = 8;

export const MAX_COLLIDERS = 56;

/** In a tank of water, slots from here on hold copies of the colliders of that engine. */
export const FIRST_BORROWED = 40;
/** How many colliders the water engine has. */
export const MAX_BORROWED = 16;

/** Cells along each side of a block, the unit that falls asleep. */
export const BLOCK_SIZE = 4;

export const materialWgsl = `${MaterialLayout.wgsl}const MAX_MATERIALS = ${MAX_MATERIALS};\n`;

const fullParticleWgsl = `alias StoredParticle = Particle;
fn particlePosition(index: u32) -> vec3f { return particles[index].position; }
fn particleVelocity(index: u32) -> vec3f { return particles[index].velocity; }
fn particleDensity(index: u32) -> f32 { return particles[index].density; }
fn particleWetness(index: u32) -> f32 { return particles[index].wetness; }
fn particleKind(index: u32) -> u32 { return particles[index].kind; }
`;

/**
 * WGSL that reads particles from a storage array called `particles` of `StoredParticle`, and
 * writes them if `writable`.
 */
export function particleWgsl(packed: boolean, writable = false): string {
  const [read, write = ''] = packedParticleWgsl.split('// WRITE\n');
  const access = packed
    ? `const PARTICLE_ROWS = ${PACKED_PARTICLES.rows}u;\n` + read! + (writable ? write : '')
    : fullParticleWgsl +
      loadFunction(ParticleLayout, 'particles') +
      (writable ? storeFunction(ParticleLayout, 'particles') : '');
  return ParticleLayout.wgsl + access;
}

/** Bytes per particle in GPU memory. */
export function particleBytes(packed: boolean): number {
  const { rows, rowWords } = particleFormat(packed);
  return rows * rowWords * 4;
}

const profileWgsl = BUCKET_PROFILE.map(([x, y]) => `vec2f(${x}, ${y})`).join(', ');

export const colliderStructWgsl =
  ColliderLayout.wgsl +
  loadFunction(ColliderLayout, 'colliders') +
  `const MAX_COLLIDERS = ${MAX_COLLIDERS};\nconst FIRST_BORROWED = ${FIRST_BORROWED}u;\n` +
  `var<private> BUCKET_PROFILE: array<vec2f, 5> = array(${profileWgsl});\n`;
export const storeColliderWgsl = storeFunction(ColliderLayout, 'colliders');
/** The same struct next to that of the water engine, which has the name `Collider` there. */
export const grainColliderWgsl = ColliderLayout.wgsl.replace(
  'struct Collider',
  'struct GrainCollider',
);
export const attachmentWgsl = AttachmentLayout.wgsl;
export const bodyWgsl = `${BodyLayout.wgsl}const MAX_BODIES = ${MAX_BODIES};\n`;

/** What the shaders of the living ground share. Lengths are in cells, from the corner of the world. */
export const LandLayout = defineStruct('Land', {
  /** Middle of the part that is loose, and how far it goes to each side: ground comes loose up to here. */
  focus: 'vec2f',
  reach: 'f32',
  /** And turns firm again from here on. */
  release: 'f32',
  /** Cells over which the surface gives way to the grains, or 0 to change over at once. */
  blend: 'f32',
  seaLevel: 'f32',
  /** How far machines sink into loose ground at most. */
  give: 'f32',
  holdCount: 'u32',
  /** Most particles. */
  capacity: 'u32',
  /** Where the window goes right after this survey. */
  nextOrigin: 'vec3u',
  /** Index of the material that is firm for good, or more than there are. */
  pavement: 'u32',
  /** Metres that the line along its edge is wide. */
  edgeLine: 'f32',
  /** Picture of the seabed: the corner of its first pixel, and how much each covers. */
  seabedCorner: 'vec2f',
  /** The pixels to draw: the first, and how many. */
  seabedFirst: 'vec2u',
  seabedSize: 'vec2u',
  seabedPixel: 'f32',
  /** The survey that the world starts from, with the middle of its first point at the corner. */
  surveyPixel: 'f32',
  surveyCorner: 'vec2f',
  surveySize: 'vec2u',
  /** What each of the materials starts with. */
  wetnessLow: 'vec4f',
  wetnessHigh: 'vec4f',
});

/** A box that belongs to a solid. What is in it never becomes part of the ground. */
export const HoldLayout = defineStruct('Hold', {
  low: 'vec3f',
  collider: 'u32',
  high: 'vec3f',
});

export const MAX_HOLDS = 8;

export const holdsWgsl = `${HoldLayout.wgsl}const MAX_HOLDS = ${MAX_HOLDS};\n`;
