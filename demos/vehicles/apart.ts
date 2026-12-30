import { rotateVector, type Quaternion, type Vec3 } from 'webgpu-solids-physics';

/** Something heavy that the engines let pass through other heavy things. */
export interface Bulky {
  readonly pose: {
    readonly position: Vec3;
    readonly rotation?: Quaternion;
    force?: Vec3;
    torque?: Vec3;
  };
  readonly halfLength: number;
  readonly halfWidth: number;
  /** kg */
  readonly mass: number;
}

/** 1/s² for each metre that two of them overlap, and the metres from which it gets no harder. */
const STIFFNESS = 45;
const DEEPEST = 0.5;

/** Middles of a row of circles that together cover it, seen from above. */
function circles({ pose, halfLength, halfWidth }: Bulky): readonly [x: number, z: number][] {
  const reach = Math.max(halfLength - halfWidth, 0);
  const count = Math.ceil((2 * reach) / halfWidth) + 1;
  const [ax, , az] = rotateVector(pose.rotation ?? [0, 0, 0, 1], [1, 0, 0]);
  return Array.from({ length: count }, (_, i) => {
    const along = count === 1 ? 0 : reach * ((2 * i) / (count - 1) - 1);
    return [pose.position[0] + ax * along, pose.position[2] + az * along];
  });
}

/** Pushes apart what overlaps. Call once a frame, after everything has set its own `force`. */
export function keepApart(all: readonly Bulky[]): void {
  all.forEach((a, i) => {
    for (const b of all.slice(i + 1)) {
      const [dx, dz] = [
        b.pose.position[0] - a.pose.position[0],
        b.pose.position[2] - a.pose.position[2],
      ];
      if (Math.hypot(dx, dz) > a.halfLength + b.halfLength) continue;
      let deepest = 0;
      let push: [number, number] = [0, 0];
      let place: [number, number] = [0, 0];
      for (const [px, pz] of circles(a)) {
        for (const [qx, qz] of circles(b)) {
          const distance = Math.hypot(qx - px, qz - pz) || 1e-6;
          const depth = a.halfWidth + b.halfWidth - distance;
          if (depth <= deepest) continue;
          deepest = depth;
          const [nx, nz] = [(qx - px) / distance, (qz - pz) / distance];
          const size = Math.min(depth, DEEPEST) * STIFFNESS * Math.min(a.mass, b.mass);
          push = [nx * size, nz * size];
          place = [px + nx * a.halfWidth, pz + nz * a.halfWidth];
        }
      }
      if (deepest === 0) continue;
      shove(b, push, place);
      shove(a, [-push[0], -push[1]], place);
    }
  });
}

function shove({ pose }: Bulky, [fx, fz]: [number, number], [px, pz]: [number, number]): void {
  const [x, y, z] = pose.force ?? [0, 0, 0];
  pose.force = [x + fx, y, z + fz];
  const [tx, ty, tz] = pose.torque ?? [0, 0, 0];
  const [ax, az] = [px - pose.position[0], pz - pose.position[2]];
  pose.torque = [tx, ty + az * fx - ax * fz, tz];
}
