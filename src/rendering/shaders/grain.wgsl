// The look of single grains. Far more of them are drawn than are simulated.

// PCG hash (Jarzynski and Olano, 2020).
fn hash(input: vec3u) -> vec3u {
  var v = input * 1664525u + 1013904223u;
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  v ^= v >> vec3u(16u);
  v.x += v.y * v.z;
  v.y += v.z * v.x;
  v.z += v.x * v.y;
  return v;
}

fn random(seed: vec3u) -> vec3f {
  return vec3f(hash(seed)) / 4294967296.0;
}

// Color of the grain at `place`, in metres. `pixel` is the size of a pixel there: grains that are
// smaller than that would only flicker, so they fade into their average.
fn grainColor(material: Material, place: vec3f, seed: u32, pixel: f32) -> vec3f {
  let size = material.grainSize;
  let cell = vec3u(vec3i(floor(place / size)) + 32768);
  let coarse = vec3u(vec3i(floor(place / (size * 3.0))) + 32768);
  let fine = random(cell + vec3u(seed, seed * 7u, 0u));
  let patchy = random(coarse + vec3u(seed * 3u, 0u, seed));
  let sharp = clamp(size / max(pixel, 1e-6) - 0.6, 0.0, 1.0);
  let blurry = clamp(3.0 * size / max(pixel, 1e-6) - 0.6, 0.0, 1.0);
  let strength = material.variation * frame.grain;
  let brightness = 1.0 + strength *
    (sharp * (fine.x - 0.5) + 0.5 * blurry * (patchy.x - 0.5)) * 1.6;
  // A little warmer or colder, so it does not look like noise on a photo.
  let tint = 1.0 + strength * 0.25 * sharp * (fine.y - 0.5) * vec3f(1.0, 0.0, -1.0);
  return material.color * max(brightness, 0.1) * tint;
}
