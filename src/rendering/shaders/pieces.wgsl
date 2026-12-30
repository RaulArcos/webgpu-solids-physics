// Close to the camera, a loose particle is drawn as several smaller ones, or thrown soil would look like it is
// made of balls. The pieces start out in the place of their particle and spread as the camera comes closer.
// They only exist in the picture.

const PIECES = 8u;
// An entry of the list to draw is the index of a particle, and above that the number of the piece plus 1, or 0
// for all of it.
const PIECE_SHIFT = 28u;
const INDEX_MASK = (1u << PIECE_SHIFT) - 1u;

// Densities between which a particle counts as loose. In anything denser, the gaps between the pieces would
// show as cracks.
const LOOSE = vec2f(0.25, 0.4);

// How far a particle is on its way from one lump to pieces, 0 to 1. `reach` is the distance from the camera at
// which that starts.
fn splitShare(density: f32, distance: f32, reach: f32) -> f32 {
  if (distance >= reach) {
    return 0.0;
  }
  let looseness = 1.0 - smoothstep(LOOSE.x, LOOSE.y, density);
  return looseness * (1.0 - smoothstep(0.5, 1.0, distance / reach));
}
