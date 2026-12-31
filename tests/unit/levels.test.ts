import { describe, expect, it } from 'vitest';
import type { Vec3 } from 'webgpu-solids-physics';
import { OFFROAD } from '../../demos/offroad/course';
import { bowl, kicker, landing, Ramps, runout } from '../../demos/offroad/ramps';
import { Boundary } from '../../demos/offroad/boundary';
import { SHIPS } from '../../demos/vehicles/ships';
import { findLand, findWater } from '../../demos/offroad/spots';

const FRAME = 1 / 60;

describe.each([['off-road course', OFFROAD]])('the %s', (_, level) => {
  it.each([10, 28])('stops a boat at %i m/s behind its edge and does not throw it back', (fast) => {
    const boundary = new Boundary(level);
    const pose = {
      position: [level.world.width / 2 - 40, level.seaLevel, 0] as Vec3,
      force: [0, 0, 0] as Vec3,
    };
    const boat = { pose, halfLength: 4, halfWidth: 1.5, mass: 5000 };
    let speed = fast;
    for (let time = 0; time < 12; time += FRAME) {
      pose.force = [0, 0, 0];
      boundary.hold([boat]);
      speed += (pose.force[0] / boat.mass) * FRAME;
      pose.position = [pose.position[0] + speed * FRAME, level.seaLevel, 0];
      expect(pose.position[0]).toBeLessThan(level.world.width / 2);
    }
    expect(speed).toBeLessThan(0);
    expect(speed).toBeGreaterThan(-5);
  });

  it('has marks all around it, evenly spaced', () => {
    const places = new Boundary(level).models.map(({ position }) => position!);
    places.forEach(([x, , z], i) => {
      const [nextX, , nextZ] = places[(i + 1) % places.length]!;
      const gap = Math.hypot(nextX - x, nextZ - z);
      expect(gap).toBeGreaterThan(8);
      expect(gap).toBeLessThan(9.5);
    });
  });

  it('has room for every vehicle that somebody adds, wherever they are', () => {
    for (const near of [level.lineUp[level.first], level.overview.target]) {
      expect(findLand(level, near, { halfLength: 3.1, halfWidth: 1.3 }, [])).not.toBeNull();
      for (const { size, draught } of Object.values(SHIPS)) {
        const hull = { halfLength: size[0] / 2, halfWidth: size[2] / 2, draught };
        expect(findWater(level, near, hull, [])).not.toBeNull();
      }
    }
  });
});

describe('ramps', () => {
  it('start level with the ground and end as high as they say', () => {
    const up = kicker(12, 2);
    expect(up(0)).toBe(0);
    expect(up(12)).toBeCloseTo(2);
    // Straight at its end, so that nothing throws the tail of a car up.
    expect(up(12) - up(11)).toBeCloseTo(up(10) - up(9));
    expect(landing(9, 1)(0)).toBeCloseTo(1);
    expect(landing(9, 1)(9)).toBeCloseTo(0);
    expect(runout(16, 2, 0.4)(0)).toBeCloseTo(2);
    expect(runout(16, 2, 0.4)(16)).toBeCloseTo(0.4);
    expect(bowl(4, 3.5)(-1)).toBe(0);
    expect(bowl(4, 3.5)(9)).toBeCloseTo(bowl(4, 3.5)(3.5));
  });

  it('are ground to stand on only where they are', () => {
    const ramps = new Ramps([{ min: [0, 0], max: [4, 4], rise: () => 1 }], 3);
    expect(ramps.heightAt(2, 2)).toBe(4);
    expect(ramps.heightAt(-1, 2)).toBeNull();
  });
});
