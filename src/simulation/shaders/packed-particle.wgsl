// A particle in 80 bytes instead of 112. Only values that are measured afresh every step go to half
// precision. Those that add up tiny changes, like the strain, would stop changing.
//
// It is split into rows. The buffer holds the first row of all particles, then the second row of all, and
// so on, so a stage that only needs positions reads nothing else.

// 0: position, then material and seed in the lower half and bond in the upper half
// 1: velocity, then affineZ.z and density as halves
// 2: strain, looseness
// 3: shear, wetness
// 4: the rest of the affine velocity as halves
alias StoredParticle = vec4u;

fn rowAt(index: u32, row: u32) -> u32 {
  return index + row * (arrayLength(&particles) / PARTICLE_ROWS);
}

fn particlePosition(index: u32) -> vec3f { return bitcast<vec3f>(particles[index].xyz); }
fn particleVelocity(index: u32) -> vec3f { return bitcast<vec3f>(particles[rowAt(index, 1u)].xyz); }
fn particleDensity(index: u32) -> f32 { return unpack2x16float(particles[rowAt(index, 1u)].w).y; }
fn particleWetness(index: u32) -> f32 { return bitcast<f32>(particles[rowAt(index, 3u)].w); }
fn particleKind(index: u32) -> u32 { return particles[index].w & 0xffffu; }

fn loadParticle(index: u32) -> Particle {
  let place = particles[index];
  let motion = particles[rowAt(index, 1u)];
  let strain = bitcast<vec4f>(particles[rowAt(index, 2u)]);
  let shear = bitcast<vec4f>(particles[rowAt(index, 3u)]);
  let affine = particles[rowAt(index, 4u)];
  let a = unpack2x16float(affine.x);
  let b = unpack2x16float(affine.y);
  let c = unpack2x16float(affine.z);
  let d = unpack2x16float(affine.w);
  let e = unpack2x16float(motion.w);
  var item: Particle;
  item.position = bitcast<vec3f>(place.xyz);
  item.kind = place.w & 0xffffu;
  item.bond = f32(place.w >> 16u) / 65535.0;
  item.velocity = bitcast<vec3f>(motion.xyz);
  item.strain = strain.xyz;
  item.looseness = strain.w;
  item.shear = shear.xyz;
  item.wetness = shear.w;
  item.affineX = vec3f(a, b.x);
  item.affineY = vec3f(b.y, c);
  item.affineZ = vec3f(d, e.x);
  item.density = e.y;
  return item;
}
// WRITE
fn storeParticle(index: u32, item: Particle) {
  let bond = u32(round(clamp(item.bond, 0.0, 1.0) * 65535.0));
  let last = pack2x16float(vec2f(item.affineZ.z, item.density));
  particles[index] = vec4u(bitcast<vec3u>(item.position), (item.kind & 0xffffu) | (bond << 16u));
  particles[rowAt(index, 1u)] = vec4u(bitcast<vec3u>(item.velocity), last);
  particles[rowAt(index, 2u)] = bitcast<vec4u>(vec4f(item.strain, item.looseness));
  particles[rowAt(index, 3u)] = bitcast<vec4u>(vec4f(item.shear, item.wetness));
  particles[rowAt(index, 4u)] = vec4u(
    pack2x16float(item.affineX.xy),
    pack2x16float(vec2f(item.affineX.z, item.affineY.x)),
    pack2x16float(item.affineY.yz),
    pack2x16float(item.affineZ.xy),
  );
}
