// Color and relief of the material at a place. One pattern runs through all of the ground, so nothing
// shows where one particle ends and the next begins.

struct GrainLook {
  // Multiplies the color of the material.
  tint: vec3f,
  // Added to the normal.
  tilt: vec3f,
}

// Clods of soil, relative to the size of a grain.
const CLOD_SIZE = 5.0;
const PATCH_SIZE = 23.0;

// Every pattern is laid out in cells. They are turned to an odd angle, a different one for each
// pattern, because along the axes they would line up with the ground and show as rows and columns.
const GRAIN_TURN = mat3x3f(
  0.7866, 0.6171, -0.0210,
  -0.3708, 0.4992, 0.7832,
  0.4938, -0.6082, 0.6214,
);
const LUMP_TURN = mat3x3f(
  0.7083, 0.2891, -0.6440,
  -0.4561, 0.8837, -0.1050,
  0.5388, 0.3681, 0.7578,
);

// Smooth noise from 0 to 1 in w, and its slope in xyz.
fn lumps(point: vec3f) -> vec4f {
  let place = LUMP_TURN * point;
  let low = floor(place);
  let f = place - low;
  let u = f * f * (3.0 - 2.0 * f);
  let du = 6.0 * f * (1.0 - f);
  let a = vec2f(randomAt(low).x, randomAt(low + vec3f(1, 0, 0)).x);
  let b = vec2f(randomAt(low + vec3f(0, 1, 0)).x, randomAt(low + vec3f(1, 1, 0)).x);
  let c = vec2f(randomAt(low + vec3f(0, 0, 1)).x, randomAt(low + vec3f(1, 0, 1)).x);
  let d = vec2f(randomAt(low + vec3f(0, 1, 1)).x, randomAt(low + vec3f(1, 1, 1)).x);
  let near = mix(a, b, u.y);
  let far = mix(c, d, u.y);
  let ends = mix(near, far, u.z);
  let slope = vec3f(
    ends.y - ends.x,
    mix(mix(b.x - a.x, b.y - a.y, u.x), mix(d.x - c.x, d.y - c.y, u.x), u.z),
    mix(far.x - near.x, far.y - near.y, u.x),
  );
  return vec4f((slope * du) * LUMP_TURN, mix(ends.x, ends.y, u.x));
}

struct Grain {
  // In grain sizes, like the place that was asked for.
  center: vec3f,
  chance: vec3f,
  // 0 on the border with the next one.
  inside: f32,
}

// The nearest of the points that are strewn through space decides which grain this is.
fn grainAt(point: vec3f) -> Grain {
  let place = GRAIN_TURN * point;
  let base = floor(place - 0.5);
  var first = 1e9;
  var second = 1e9;
  var grain: Grain;
  for (var i = 0u; i < 8u; i++) {
    let cell = base + vec3f(vec3u(i, i >> 1u, i >> 2u) & vec3u(1u));
    let chance = randomAt(cell);
    let center = cell + 0.15 + 0.7 * chance;
    let gap = distance(center, place);
    if (gap < first) {
      second = first;
      first = gap;
      grain = Grain(center, chance, 0.0);
    } else {
      second = min(second, gap);
    }
  }
  // Multiplying from the left turns back.
  grain.center = grain.center * GRAIN_TURN;
  grain.inside = second - first;
  return grain;
}

// `place` is in metres and `pixel` the size of a pixel there. What is smaller than that would only
// flicker, so it fades into its average.
fn grainLook(material: Material, place: vec3f, pixel: f32) -> GrainLook {
  let size = material.grainSize;
  let strength = material.variation * frame.grain;
  let sharp = smoothstep(0.7, 2.5, size / pixel);
  let blurry = smoothstep(0.7, 2.5, CLOD_SIZE * size / pixel);
  var brightness = 1.0;
  var warmth = 0.0;
  var tilt = vec3f(0.0);

  if (sharp > 0.0) {
    let scaled = place / size;
    let grain = grainAt(scaled);
    let other = fract(grain.chance.yzx * 57.31 + grain.chance * 13.7);
    let crack = 1.0 - smoothstep(0.0, 0.3, grain.inside);
    brightness += sharp * strength * (1.4 * (other.x - 0.5) - 0.45 * crack);
    warmth += sharp * strength * 0.25 * (other.y - 0.5);
    // Every grain has its own face towards the light, and is a little round.
    tilt += sharp * strength * (1.2 * (other.zxy - 0.5) + 0.9 * (scaled - grain.center));
  }
  if (blurry > 0.0) {
    let clods = lumps(place / (size * CLOD_SIZE));
    brightness += blurry * strength * 0.7 * (clods.w - 0.5);
    tilt -= blurry * strength * 0.5 * clods.xyz;
  }
  let patches = lumps(place / (size * PATCH_SIZE) + 7.7);
  brightness += strength * 0.45 * (patches.w - 0.5);
  tilt -= strength * 0.25 * patches.xyz;
  return GrainLook(max(brightness, 0.12) * (1.0 + warmth * vec3f(1.0, 0.0, -1.0)), tilt);
}
