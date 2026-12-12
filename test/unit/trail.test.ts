import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { routeBack } from '../../src/bot/trail.js';

/** Points every 3 blocks along straight legs through the given corners. */
function path(...corners: Vec3[]): Vec3[] {
  const pts = [corners[0]!];
  for (let i = 1; i < corners.length; i++) {
    const a = corners[i - 1]!;
    const b = corners[i]!;
    const steps = Math.max(1, Math.round(a.distanceTo(b) / 3));
    for (let s = 1; s <= steps; s++) pts.push(a.plus(b.minus(a).scaled(s / steps)));
  }
  return pts;
}

test('routeBack: from far off it joins the trail at the cheapest point and follows it down to the end', () => {
  // From the base east along the surface, then down a staircase to y 6, where the bot died.
  const trail = path(new Vec3(0, 64, 0), new Vec3(30, 64, 0), new Vec3(60, 6, 0));
  const route = routeBack(trail, new Vec3(-100, 64, 0));
  assert.ok(route[0]!.equals(trail[0]!), 'joins at the base, the end of the trail nearest to it');
  assert.ok(route.at(-1)!.equals(trail.at(-1)!), 'ends where the bot died');
  for (let i = 1; i < route.length; i++) assert.ok(route[i]!.distanceTo(route[i - 1]!) <= 6.01, `waypoint ${i} within 6 of the last`);
  // From part way down the stairs, it joins there rather than at the top.
  const mid = routeBack(trail, new Vec3(45, 36, 1));
  assert.ok(mid[0]!.y < 45 && mid[0]!.y > 25, `joined at y ${mid[0]!.y}`);
});

test('routeBack: an out-and-back side trip on the trail is cut out', () => {
  // Down the stairs, along a tunnel 30 blocks to a dead end and back, then on down to the death spot.
  const trail = path(new Vec3(0, 64, 0), new Vec3(20, 40, 0), new Vec3(20, 40, 30), new Vec3(20, 40, 0), new Vec3(40, 10, 0));
  const route = routeBack(trail, new Vec3(0, 64, 0));
  assert.ok(route.every((w) => w.z < 7), `no waypoint far down the side tunnel: ${route.map((w) => w.z.toFixed(0)).join(',')}`);
  assert.ok(route.at(-1)!.equals(new Vec3(40, 10, 0)));
});

test('routeBack: no trail, no route', () => {
  assert.deepEqual(routeBack([], new Vec3(0, 64, 0)), []);
});

test('routeBack: from a respawn closer to the death spot in a straight line, still down its own stairs', () => {
  // Stairs from the top of a hill (x 0) east and down to x 29, y 167; respawned 72 blocks east, on top.
  const trail = path(new Vec3(0, 196, 0), new Vec3(29, 167, 0));
  const route = routeBack(trail, new Vec3(101, 196, 0));
  assert.ok(route[0]!.equals(trail[0]!), `joined at ${route[0]}`);
});
