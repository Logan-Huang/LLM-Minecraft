import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { routeBack } from '../../src/bot/trail.js';
import { CROWD_ZONE, crowdGone, nearCrowdLeft } from '../../src/skills/nether.js';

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

test('findFortress turns off its own search trail instead of going back along it', async () => {
  const { overTrail, sideOffTrail, turnFrom } = await import('../../src/skills/nether.js');
  // Recording 40: a tunnel west along z 275079 from x 162495 to 162328, 16 blocks a leg.
  const trail: Vec3[] = [];
  for (let x = 162495; x >= 162328; x -= 16) trail.push(new Vec3(x, 51, 275079));
  const end = new Vec3(162328, 51, 275079);
  assert.equal(overTrail(trail, end, 'east'), true, 'east is back along the tunnel');
  assert.equal(overTrail(trail, end, 'west'), false);
  assert.equal(overTrail(trail, end, 'north'), false);
  assert.equal(overTrail(trail, end, 'south'), false);
  // Blocked west and north: south, not back east.
  assert.equal(turnFrom('north', false, new Set(['west', 'north']), trail, end), 'south');
  // Every other way blocked here: back east is all there is.
  assert.equal(turnFrom('south', false, new Set(['west', 'north', 'south']), trail, end), 'east');
  // A leg back east along the tunnel, then a side way off it from there.
  const back = new Vec3(162344, 51, 275079);
  assert.equal(overTrail(trail, back, 'east'), true);
  assert.equal(sideOffTrail('east', new Set(), trail, back), 'south');
  assert.equal(sideOffTrail('east', new Set(['south']), trail, back), 'north');
  assert.equal(sideOffTrail('east', new Set(['south', 'north']), trail, back), undefined);
  // With no trail, the old order: a quarter turn first, the side alternating.
  assert.equal(turnFrom('west', false, new Set(['west']), [], end), 'north');
  assert.equal(turnFrom('west', true, new Set(['west']), [], end), 'south');
});

test('findFortress turns off its main bearing a quarter at a time, back only when nothing else is open', async () => {
  const { backOf, turnFrom } = await import('../../src/skills/nether.js');
  const at = new Vec3(0, 50, 0);
  assert.equal(backOf('east'), 'west');
  assert.equal(backOf('north'), 'south');
  // Recording 73: east blocked, then south: the old order took north, then west, back along the main way.
  assert.equal(turnFrom('east', false, new Set(['east']), [], at, 'east'), 'south');
  assert.equal(turnFrom('south', true, new Set(['east', 'south']), [], at, 'east'), 'north');
  assert.equal(turnFrom('north', false, new Set(['east', 'south', 'north']), [], at), 'west');
  // Going north round the lava, north blocked: back east, not on west.
  assert.equal(turnFrom('north', true, new Set(['north']), [], at, 'east'), 'east');
  assert.equal(turnFrom('north', false, new Set(['north']), [], at, 'east'), 'east');
  assert.equal(turnFrom('north', false, new Set(['north']), [], at), 'east');
  assert.equal(turnFrom('north', true, new Set(['north']), [], at), 'west');
  // Every other way blocked here: back it is.
  assert.equal(turnFrom('north', true, new Set(['north', 'east', 'south']), [], at, 'east'), 'west');
});

test('nearCrowdLeft: 40 blocks round a crowd of blazes left, for 5 minutes', () => {
  const now = 1_000_000;
  // Recording 44: 8 blazes left round a spawner, and the next spawner it went to 30 blocks off.
  const zones = [{ p: new Vec3(-237464, 63, 312644), at: now - 60_000 }];
  assert.equal(nearCrowdLeft(zones, new Vec3(-237492, 63, 312654), now), true);
  assert.equal(nearCrowdLeft(zones, new Vec3(-237464 + 45, 63, 312644), now), false);
  // Five minutes on, they have despawned: back to it.
  assert.equal(nearCrowdLeft(zones, new Vec3(-237492, 63, 312654), now + 241_000), false);
  assert.equal(nearCrowdLeft([], new Vec3(0, 64, 0), now), false);
  assert.equal(CROWD_ZONE, 40);
});

test('crowdGone: the bot near enough to know, and at most one blaze left there', () => {
  // Recording 71: walls at (787567, 75, -675281), the crowd left there; 5 of 6 shot dead from them,
  // the last one 24 blocks off by the spawner, and the rods 18 blocks off.
  const zone = { p: new Vec3(787567, 75, -675281) };
  const me = new Vec3(787567, 75, -675281);
  const last = new Vec3(787586, 77, -675296);
  assert.equal(crowdGone(zone, me, [last]), true);
  assert.equal(crowdGone(zone, me, []), true);
  // Two or more still there: still a crowd.
  assert.equal(crowdGone(zone, me, [last, new Vec3(787583, 79, -675295)]), false);
  // Blazes further off count for nothing (they are not the crowd left there).
  assert.equal(crowdGone(zone, me, [last, new Vec3(787567 + 40, 75, -675281)]), true);
  // Too far off to know what is still there: kept.
  assert.equal(crowdGone(zone, new Vec3(787567 + 50, 75, -675281), []), false);
});
