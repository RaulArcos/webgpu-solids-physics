// A particle in 80 bytes instead of 112. Only values that are measured afresh every step go to half
// precision. Those that add up tiny changes, like the strain, would stop changing.

struct StoredParticle {
  // 0-2 position, 3-5 velocity, 6-8 strain, 9-11 shear, 12 looseness, 13 wetness,
  // 14-18 affine and density as halves, 19 material, seed and bond.
  words: array<u32, 20>,
}

fn storedFloat(index: u32, word: u32) -> f32 {
  return bitcast<f32>(particles[index].words[word]);
}

fn storedVector(index: u32, word: u32) -> vec3f {
  return vec3f(
    storedFloat(index, word),
    storedFloat(index, word + 1u),
    storedFloat(index, word + 2u),
  );
}

fn particlePosition(index: u32) -> vec3f { return storedVector(index, 0u); }
fn particleVelocity(index: u32) -> vec3f { return storedVector(index, 3u); }
fn particleDensity(index: u32) -> f32 { return unpack2x16float(particles[index].words[18]).y; }
fn particleWetness(index: u32) -> f32 { return storedFloat(index, 13u); }
fn particleKind(index: u32) -> u32 { return particles[index].words[19] & 0xffffu; }

fn loadParticle(index: u32) -> Particle {
  let a = unpack2x16float(particles[index].words[14]);
  let b = unpack2x16float(particles[index].words[15]);
  let c = unpack2x16float(particles[index].words[16]);
  let d = unpack2x16float(particles[index].words[17]);
  let e = unpack2x16float(particles[index].words[18]);
  var item: Particle;
  item.position = particlePosition(index);
  item.velocity = particleVelocity(index);
  item.strain = storedVector(index, 6u);
  item.shear = storedVector(index, 9u);
  item.looseness = storedFloat(index, 12u);
  item.wetness = storedFloat(index, 13u);
  item.affineX = vec3f(a, b.x);
  item.affineY = vec3f(b.y, c);
  item.affineZ = vec3f(d, e.x);
  item.density = e.y;
  let last = particles[index].words[19];
  item.kind = last & 0xffffu;
  item.bond = f32(last >> 16u) / 65535.0;
  return item;
}
// WRITE
fn storeVector(index: u32, word: u32, value: vec3f) {
  particles[index].words[word] = bitcast<u32>(value.x);
  particles[index].words[word + 1u] = bitcast<u32>(value.y);
  particles[index].words[word + 2u] = bitcast<u32>(value.z);
}

fn storeParticle(index: u32, item: Particle) {
  storeVector(index, 0u, item.position);
  storeVector(index, 3u, item.velocity);
  storeVector(index, 6u, item.strain);
  storeVector(index, 9u, item.shear);
  particles[index].words[12] = bitcast<u32>(item.looseness);
  particles[index].words[13] = bitcast<u32>(item.wetness);
  particles[index].words[14] = pack2x16float(item.affineX.xy);
  particles[index].words[15] = pack2x16float(vec2f(item.affineX.z, item.affineY.x));
  particles[index].words[16] = pack2x16float(item.affineY.yz);
  particles[index].words[17] = pack2x16float(item.affineZ.xy);
  particles[index].words[18] = pack2x16float(vec2f(item.affineZ.z, item.density));
  let bond = u32(round(clamp(item.bond, 0.0, 1.0) * 65535.0));
  particles[index].words[19] = (item.kind & 0xffffu) | (bond << 16u);
}
