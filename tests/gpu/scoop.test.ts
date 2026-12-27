import { describe, expect, it } from 'vitest';
import { rotateVector, rotationAround } from '../../src/math/quaternion';
import type { Vec3 } from '../../src/math/vec3';
import { BUCKET_PROFILE, type BucketCollider } from '../../src/simulation/collider';
import { createSimulation, device, readParticles, run } from './harness';

const SIZE: Vec3 = [1.3, 0.72, 1.25];
const GROUND = 2;

/** Whether a point is in the bucket, given in its own frame from its corner. */
function isHeld(x: number, y: number): boolean {
  return BUCKET_PROFILE.slice(0, -1).every(([ax, ay], i) => {
    const [bx, by] = BUCKET_PROFILE[i + 1]!;
    const [px, py] = [bx - ax, by - ay].map((v, axis) => v * SIZE[axis]!) as [number, number];
    return (x - ax * SIZE[0]) * py - (y - ay * SIZE[1]) * px < 0;
  });
}

const corners = BUCKET_PROFILE.map(([x, y]) => [x * SIZE[0], y * SIZE[1]] as const);

/** Whether a point is on the open side. */
function isInFront(x: number, y: number): boolean {
  const [tip, hinge] = [corners[0]!, corners[4]!];
  return (y - tip[1]) * (hinge[0] - tip[0]) > (x - tip[0]) * (hinge[1] - tip[1]);
}

function distanceToShell(x: number, y: number): number {
  const gaps = corners.slice(0, -1).map(([ax, ay], i) => {
    const [dx, dy] = [corners[i + 1]![0] - ax, corners[i + 1]![1] - ay];
    const along = ((x - ax) * dx + (y - ay) * dy) / (dx ** 2 + dy ** 2);
    const t = Math.min(Math.max(along, 0), 1);
    return Math.hypot(x - ax - dx * t, y - ay - dy * t);
  });
  return Math.min(...gaps);
}

describe.skipIf(!device)('scooping', () => {
  it.each([
    ['loose sand', { base: 'sand', dampCohesion: 900 }, 0.3],
    ['damp topsoil', { base: 'dirt', cohesion: 1500, dampCohesion: 2500 }, 0.6],
    ['firm subsoil', { base: 'dirt', cohesion: 6000, dampCohesion: 6000 }, 0.5],
  ] as const)('%s leaves nothing hanging around the bucket', async (_, material, wetness) => {
    const cellSize = 0.2;
    const simulation = createSimulation({
      tank: { width: 8, height: 6, depth: 5 },
      cells: (8 * 6 * 5) / cellSize ** 3,
      firmness: 2.5,
      materials: [{ ...material }],
      fill: [{ height: GROUND, wetness }],
      maxFill: 0.4,
    });
    const bucket: BucketCollider = { shape: 'bucket', position: [0, 0, 0], size: SIZE };
    const frames = 260;
    const pose = (frame: number) => {
      const time = frame / 60;
      // Teeth down, drag, curl until the opening looks up, and lift.
      const dig = Math.min(time / 1.2, 1);
      const curl = Math.min(Math.max((time - 1) / 1.2, 0), 1);
      const lift = Math.max(time - 2.3, 0);
      bucket.rotation = rotationAround([0, 0, 1], -80 - 100 * curl);
      bucket.position = [1.2 - 1.2 * dig - 0.5 * curl, 2.6 - 0.8 * dig + lift * 0.9, 0];
    };
    pose(0);
    simulation.setColliders([bucket], 0);
    for (let frame = 1; frame <= frames; frame++) {
      pose(frame);
      simulation.setColliders([bucket], 1 / 60);
      await run(simulation, 1 / 60);
    }
    const { positions } = await readParticles(simulation);
    simulation.destroy();
    const [qx, qy, qz, qw] = bucket.rotation!;
    let held = 0;
    let hanging = 0;
    for (const point of positions) {
      if (point[1] < GROUND + 0.9) continue;
      const local = rotateVector(
        [-qx, -qy, -qz, qw],
        [0, 1, 2].map((axis) => point[axis]! - bucket.position[axis]!) as unknown as Vec3,
      );
      if (Math.hypot(...local) > 1.7) continue;
      const [x, y] = [local[0] + SIZE[0] / 2, local[1] + SIZE[1] / 2];
      const beside = Math.max(Math.abs(local[2]) - SIZE[2] / 2, 0);
      if (beside === 0 && isHeld(x, y)) held++;
      // In front of the opening it is only heaped up. The shell itself is about a cell thick.
      else if (!isInFront(x, y) && Math.hypot(beside, distanceToShell(x, y)) > cellSize) hanging++;
    }
    expect(held).toBeGreaterThan(100);
    expect(hanging / held).toBeLessThan(0.02);
  });
});
