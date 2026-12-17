import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { noteTrailMiss, recordTrail, routeBack, trailBefore, trailEarlier, trailEarlierVisits, trailHome, trailMissHere, trailThisVisit, trailToward, trailWalkEnd } from '../../src/bot/trail.js';
import { CROWD_ZONE, crowdGone, crowdToLeave, nearCrowdLeft } from '../../src/skills/nether.js';
import { roundCrowd } from '../../src/skills/endgame.js';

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

test('routeBack: in the Nether (off the trail counted 3), a winding way out walked back from its start, not cut by a new tunnel (recording 85)', () => {
  // From the portal 300 east, then 300 north and 300 east again to the spawner: 900 along, 671 straight.
  const trail = path(new Vec3(0, 40, 0), new Vec3(300, 40, 0), new Vec3(300, 40, -300), new Vec3(600, 56, -300));
  const from = new Vec3(-4, 40, 6);
  const old = routeBack(trail, from)[0]!;
  assert.ok(old.distanceTo(from) > 300, `counted as walking, a join far off is the cheaper (${old})`);
  const route = routeBack(trail, from, 6, 3);
  assert.ok(route[0]!.distanceTo(trail[0]!) < 1, `joined at ${route[0]}`);
  assert.ok(route.at(-1)!.equals(trail.at(-1)!));
});

test('trailBefore: from the last jump before the death on, not back along an older trail that ended elsewhere', () => {
  const bot = { health: 20, entity: { onGround: true, position: new Vec3(0, 64, 0) }, game: { dimension: 'the_nether' } };
  const at = (x: number, z: number, t: number) => {
    bot.entity.position = new Vec3(x, 40, z);
    recordTrail(bot as never, t);
  };
  // A first visit out to x 120 (a death there), then from the portal again north to z -60, dying there.
  for (let x = 0; x <= 120; x += 5) at(x, 0, x);
  for (let z = 0; z >= -60; z -= 5) at(0, z, 1000 - z);
  at(0, -100, 2000); // after the death
  const t = trailBefore(bot as never, 1060, 'the_nether');
  assert.deepEqual(t.map((p) => p.z), [0, -5, -10, -15, -20, -25, -30, -35, -40, -45, -50, -55, -60]);
});

test('recordTrail: each dimension keeps its own 1200 points; walking in one does not wear away the other (recording 85)', () => {
  const bot = { health: 20, entity: { onGround: true, position: new Vec3(0, 64, 0) }, game: { dimension: 'the_nether' } };
  for (let i = 0; i < 1000; i++) {
    bot.entity.position = new Vec3(i * 4, 40, 0);
    recordTrail(bot as never, i);
  }
  bot.game.dimension = 'overworld';
  for (let i = 0; i < 1500; i++) {
    bot.entity.position = new Vec3(i * 4, 64, 500);
    recordTrail(bot as never, 2000 + i);
  }
  const n = trailBefore(bot as never, 1000, 'the_nether');
  assert.equal(n.length, 1000, 'all the Nether trail kept');
  assert.equal(n[0]!.x, 0);
  const o = trailBefore(bot as never, 10_000, 'overworld');
  assert.equal(o.length, 1200, 'the Overworld its latest 1200');
  assert.equal(o[0]!.x, 300 * 4);
});

test('trailToward: back the way it came to its portal, not across the lava sea (recording 75)', () => {
  // From the portal west through its own tunnel along z 24, into a fortress, then north-east out along
  // a bridge to its end over the lava sea, 30 blocks nearer the portal in a straight line.
  const portal = new Vec3(-33, 36, 88);
  const trail = path(new Vec3(-36, 37, 86), new Vec3(-40, 50, 24), new Vec3(-450, 50, 24), new Vec3(-620, 55, 66), new Vec3(-576, 55, 66));
  const end = new Vec3(-576, 55, 66);
  const route = trailToward(trail, end, portal)!;
  assert.ok(route, 'a way back along the trail');
  assert.ok(route.at(-1)!.distanceTo(portal) <= 8, `ends by the portal: ${route.at(-1)}`);
  assert.ok(route[0]!.distanceTo(end) <= 6, `starts by the bot: ${route[0]}`);
  // West first, back along the bridge (not east over the lava sea).
  assert.ok(route[1]!.x < end.x, `first steps west: ${route[1]}`);
  for (let i = 1; i < route.length; i++) assert.ok(route[i]!.distanceTo(route[i - 1]!) <= 6.01, `waypoint ${i} within 6 of the last`);
  // Through the tunnel along z 24.
  assert.ok(route.some((w) => Math.abs(w.x + 200) < 4 && Math.abs(w.z - 24) < 1), 'by way of its tunnel');
});

test('trailHome: back to the portal along its own tunnels, not a new one dug straight (recording 83)', () => {
  // Out of the portal north 120, west 60 and north 200 to a fortress; then east 40 to a spawner.
  const portal = new Vec3(0, 44, 0);
  const trail = path(new Vec3(1, 44, 1), new Vec3(1, 50, -120), new Vec3(-60, 50, -120), new Vec3(-60, 55, -320), new Vec3(-20, 60, -320));
  const here = trail.at(-1)!;
  const route = trailHome(trail, here, portal)!;
  assert.ok(route, 'a way home along the trail');
  assert.ok(route[0]!.distanceTo(here) <= 6, `starts by the bot: ${route[0]}`);
  assert.ok(route.at(-1)!.distanceTo(portal) <= 12, `ends by the portal: ${route.at(-1)}`);
  for (let i = 1; i < route.length; i++) assert.ok(route[i]!.distanceTo(route[i - 1]!) <= 6.01, `waypoint ${i} within 6 of the last`);
  // A few blocks off the trail, it joins it there; and from 12 under its bridge, 6 beside it.
  const off = trailHome(trail, new Vec3(-40, 60, -330), portal)!;
  assert.ok(off && off[0]!.distanceTo(new Vec3(-40, 60, -330)) <= 16, `joined near: ${off?.[0]}`);
  const under = trailHome(trail, new Vec3(-54, 43, -200), portal)!;
  assert.ok(under && under[0]!.distanceTo(new Vec3(-60, 55, -200)) <= 8, `joined above: ${under?.[0]}`);
});

test('trailHome: not when the trail is the long way round, nor from far off it, nor near the place', () => {
  const portal = new Vec3(0, 44, 0);
  // Out 200 north, 100 east and 190 back south: 290 blocks along it, 100 in a straight line.
  const hook = path(new Vec3(1, 44, 1), new Vec3(1, 50, -200), new Vec3(100, 50, -200), new Vec3(100, 50, -10));
  assert.equal(trailHome(hook, hook.at(-1)!, portal), undefined, 'the long way round');
  const line = path(new Vec3(1, 44, 1), new Vec3(1, 50, -200));
  assert.equal(trailHome(line, new Vec3(60, 50, -200), portal), undefined, '60 blocks off the trail');
  assert.equal(trailHome(line, new Vec3(1, 50, -20), portal), undefined, 'within 32 blocks of the place');
  assert.ok(trailHome(line, new Vec3(1, 50, -200), portal), 'on the trail, far from the place');
  // The trail never by the place: none.
  assert.equal(trailHome(path(new Vec3(40, 50, -10), new Vec3(40, 50, -200)), new Vec3(40, 50, -200), portal), undefined);
});

test('trailHome: not back through a crowd of blazes it left; joined past it when that is near', () => {
  const portal = new Vec3(0, 44, 0);
  // North 300 to a spawner, the crowd left there, then 40 east of it along a covered way.
  const trail = path(new Vec3(1, 44, 1), new Vec3(1, 50, -300), new Vec3(41, 50, -300));
  const spawner = new Vec3(1, 50, -300);
  const here = new Vec3(41, 50, -300);
  const avoid = (p: Vec3) => p.distanceTo(spawner) < Math.min(40, spawner.distanceTo(here) - 4);
  // The trail back runs past the spawner: the nearest clear point to join is over 40 blocks off.
  assert.equal(trailHome(trail, here, portal, avoid), undefined, 'not back past the crowd');
  // From 20 blocks south-east of it, the trail south of the crowd is near enough to join.
  const near = new Vec3(20, 50, -270);
  const avoidNear = (p: Vec3) => p.distanceTo(spawner) < Math.min(40, spawner.distanceTo(near) - 4);
  const route = trailHome(trail, near, portal, avoidNear)!;
  assert.ok(route, 'joined south of the crowd');
  assert.ok(route.every((w) => !avoidNear(w)), `no waypoint by the spawner: ${route.slice(0, 3).join(' ')}`);
  assert.ok(route[0]!.z > -280, `joined at ${route[0]}`);
});

test('trailToward: no way when the trail comes no nearer the place', () => {
  const trail = path(new Vec3(0, 50, 0), new Vec3(60, 50, 0));
  // The place 100 east of the trail's end: the trail's nearest point is the bot's own spot.
  assert.equal(trailToward(trail, new Vec3(60, 50, 0), new Vec3(160, 50, 0)), undefined);
  // 20 blocks nearer at best: not worth the walk.
  assert.equal(trailToward(trail, new Vec3(60, 50, 0), new Vec3(40, 50, 30)), undefined);
  assert.equal(trailToward([], new Vec3(0, 50, 0), new Vec3(100, 50, 0)), undefined);
});

test('trailToward: of the times it passed by the place, the latest', () => {
  // Out from the portal east 60 and back to it, then out west 90: back from there, not out east again.
  const trail = path(new Vec3(0, 50, 0), new Vec3(60, 50, 0), new Vec3(0, 50, 1), new Vec3(-90, 50, 1));
  const route = trailToward(trail, new Vec3(-90, 50, 1), new Vec3(0, 50, 0))!;
  assert.ok(route.every((w) => w.x <= 1), `never out east: ${route.map((w) => w.x.toFixed(0)).join(',')}`);
});

test('a walk home 53 blocks from the portal: trailHome goes straight, trailToward back the way it just came (recording 88)', () => {
  // Out from the portal east, then round north-west to a fortress 600 blocks off; home along that
  // trail as far as (-184, -171), then straight for the portal, to 53 blocks from it at (-114, -6).
  const portal = new Vec3(-77, 44, 31);
  const out = path(portal, new Vec3(-40, 44, -60), new Vec3(-184, 44, -171), new Vec3(-184, 44, -560));
  const home = path(new Vec3(-184, 44, -560), new Vec3(-184, 44, -171), new Vec3(-114, 44, -6)).slice(1);
  const trail = [...out, ...home];
  const at = new Vec3(-114, 44, -6);
  assert.ok(Math.abs(at.distanceTo(portal) - 53) < 1);
  // Worked out afresh, no way home along the trail (it is much the longer way): straight on.
  assert.equal(trailHome(trail, at, portal), undefined);
  // trailToward (for when the straight way goes nowhere) goes back over the straight walk first.
  const back = trailToward(trail, at, portal)!;
  assert.ok(back, 'a way along the trail');
  assert.ok(back[3]!.distanceTo(portal) > at.distanceTo(portal) + 10, `its first steps go away from the portal: ${back[3]}`);
  assert.ok(back.length * 6 > 4 * at.distanceTo(portal), `${back.length} waypoints for 53 blocks`);
});

test('trailThisVisit: only the trail since the bot came into this dimension, cut at a jump', () => {
  const bot = { health: 20, entity: { onGround: true, position: new Vec3(0, 64, 0) }, game: { dimension: 'overworld' } };
  const at = (x: number, z: number, dim: string, t: number) => {
    bot.game.dimension = dim;
    bot.entity.position = new Vec3(x, 64, z);
    recordTrail(bot as never, t);
  };
  for (let x = 0; x <= 30; x += 5) at(x, 0, 'overworld', x);
  for (let x = 0; x <= 30; x += 5) at(x, 50, 'the_nether', 100 + x);
  // Respawned: back in the Overworld, then a jump of 200 blocks (a second respawn) and on.
  for (let x = 0; x <= 20; x += 5) at(x, 0, 'overworld', 200 + x);
  for (let x = 200; x <= 220; x += 5) at(x, 0, 'overworld', 300 + x);
  const t = trailThisVisit(bot as never);
  assert.deepEqual(t.map((p) => p.x), [200, 205, 210, 215, 220]);
  bot.game.dimension = 'the_nether';
  assert.deepEqual(trailThisVisit(bot as never), [], 'nothing yet on this visit');
});

test('trailEarlierVisits: the earlier visits to this dimension, newest first, each cut at a jump', () => {
  const bot = { health: 20, entity: { onGround: true, position: new Vec3(0, 64, 0) }, game: { dimension: 'the_nether' } };
  const at = (x: number, z: number, dim: string, t: number) => {
    bot.game.dimension = dim;
    bot.entity.position = new Vec3(x, 40, z);
    recordTrail(bot as never, t);
  };
  for (let x = 0; x <= 30; x += 5) at(x, 0, 'the_nether', x);
  for (let x = 0; x <= 30; x += 5) at(x, 0, 'overworld', 100 + x);
  // The second visit: a jump of 100 blocks in it (a death and a respawn by the portal there).
  for (let x = 0; x <= 15; x += 5) at(x, 100, 'the_nether', 200 + x);
  for (let x = 0; x <= 15; x += 5) at(x, 200, 'the_nether', 300 + x);
  for (let x = 0; x <= 30; x += 5) at(x, 0, 'overworld', 400 + x);
  for (let x = 0; x <= 10; x += 5) at(x, 300, 'the_nether', 500 + x);
  const v = trailEarlierVisits(bot as never);
  assert.deepEqual(v.map((t) => t.map((p) => p.z)[0]), [200, 100, 0]);
  assert.deepEqual(v.map((t) => t.length), [4, 4, 7]);
  assert.deepEqual(trailThisVisit(bot as never).map((p) => p.x), [0, 5, 10], 'this visit left out');
});

test('trailEarlier: back to a fortress found on an earlier visit along the tunnels dug then, out or back along them (recording 85)', () => {
  const portal = new Vec3(0, 40, 0);
  const fortress = new Vec3(150, 40, -150);
  const onL = (r: Vec3[]) => r.every((p) => Math.abs(p.z) < 1 || Math.abs(p.x - 150) < 1);
  // Out to the fortress and died there: along it the way it went.
  const out = path(portal, new Vec3(150, 40, 0), fortress);
  const r1 = trailEarlier([out], new Vec3(2, 40, 1), fortress);
  assert.ok(r1 && onL(r1), `along the L: ${r1?.map((p) => `${p.x},${p.z}`).join(' ')}`);
  assert.ok(r1!.at(-1)!.distanceTo(fortress) <= 12);
  // Out and back to the portal (back for food): the same.
  const r2 = trailEarlier([[...out, ...out.slice().reverse()]], new Vec3(2, 40, 1), fortress);
  assert.ok(r2 && onL(r2) && r2.at(-1)!.distanceTo(fortress) <= 12);
  assert.ok(r2.length <= r1.length + 1, 'not out and back and out again');
  // The newest visit that has a way: an older one when the newest went elsewhere.
  const elsewhere = path(portal, new Vec3(-150, 40, 0));
  const r3 = trailEarlier([elsewhere, out], new Vec3(2, 40, 1), fortress);
  assert.ok(r3 && onL(r3));
  // Not joined from 60 blocks off its start, nor along a trail that never came by the place.
  assert.equal(trailEarlier([out], new Vec3(-60, 40, 0), fortress), undefined);
  assert.equal(trailEarlier([elsewhere], new Vec3(2, 40, 1), fortress), undefined);
});

test('trailMissHere: a trail walk that got nowhere is not tried again from the same spot toward the same place (recording 85)', () => {
  const bot = { entity: { position: new Vec3(2, 52, 228) } };
  const portal = new Vec3(-74, 38, 117);
  assert.equal(trailMissHere(bot as never, portal, 0), false);
  noteTrailMiss(bot as never, portal, 0);
  assert.equal(trailMissHere(bot as never, portal, 60_000), true, 'from the same spot');
  assert.equal(trailMissHere(bot as never, new Vec3(200, 60, 400), 60_000), false, 'toward another place');
  assert.equal(trailMissHere(bot as never, portal, 11 * 60_000), false, 'ten minutes on');
  bot.entity.position = new Vec3(8, 52, 228);
  assert.equal(trailMissHere(bot as never, portal, 60_000), false, 'from 6 blocks off');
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

test('crowdToLeave: a crowd of blazes by a spawner is left from it; walkers alone mark no crowd of blazes', () => {
  // Recording 81: walled in on a bridge at (70, 59, -486), 22 blocks from the spawner at (85, 56, -501),
  // with 6 wither skeletons about and no blaze within 20 blocks.
  const me = new Vec3(70.5, 59, -485.5);
  const spawner = new Vec3(85, 56, -501);
  const withers = [0, 1, 2, 3, 4, 5].map((i) => ({ name: 'wither_skeleton', position: new Vec3(62 + i, 50, -480 - i) }));
  const walkers = crowdToLeave(me, spawner, withers);
  assert.equal(walkers.blazes, false, 'no crowd of blazes to keep away from');
  assert.equal(walkers.spawner, undefined, 'the spawner is not what it leaves');
  assert.ok(walkers.from.distanceTo(new Vec3(64, 50, -483)) < 2, `away from the walkers' middle, not the spawner (${walkers.from})`);
  // Three blazes round it, the bot 22 blocks from the spawner: a crowd of blazes, left from their middle.
  const blazes = [0, 1, 2].map((i) => ({ name: 'blaze', position: new Vec3(78 + i, 62, -490) }));
  const far = crowdToLeave(me, spawner, [...withers, ...blazes]);
  assert.equal(far.blazes, true);
  assert.equal(far.spawner, undefined, 'already out of the spawner\'s range: not left from it');
  // Within 20 blocks of the spawner with three blazes about: left from the spawner.
  const near = crowdToLeave(new Vec3(75.5, 59, -495.5), spawner, blazes);
  assert.equal(near.blazes, true);
  assert.ok(near.spawner?.equals(spawner) && near.from.equals(spawner));
  // Two blazes are not a crowd of them; nobody about at all: from where the bot is.
  assert.equal(crowdToLeave(me, spawner, blazes.slice(0, 2)).blazes, false);
  assert.ok(crowdToLeave(me, undefined, []).from.equals(me.floored()));
});

test('roundCrowd: aside from a crowd left on the way on, then straight on past it', () => {
  // Recording 86: at the end of a covered way 9 blocks south of 7 wither skeletons (their middle at
  // (76, -453)), sent back to its portal at (-35, 36), 519 blocks north-north-west: the straight way
  // passes 10 blocks from them.
  const crowd = { p: { x: 76, z: -453 } };
  const me = { x: 69.5, z: -472.4 };
  const a = roundCrowd(me, -35, 36, [crowd]);
  assert.ok(a, 'a leg aside first');
  assert.ok(a.dx < -0.9, `west, the side of them the bot is on (${a.dx.toFixed(2)}, ${a.dz.toFixed(2)})`);
  assert.ok(a.blocks >= 14 && a.blocks <= 18, `${a.blocks} blocks`);
  // From the end of that leg the way on passes 24 or more off them: straight on.
  const there = { x: me.x + a.dx * a.blocks, z: me.z + a.dz * a.blocks };
  assert.equal(roundCrowd(there, -35, 36, [crowd]), undefined);
  // The same crowd behind the bot (sent south, away from them): no leg aside.
  assert.equal(roundCrowd(me, 69.5, -900, [crowd]), undefined);
  // A crowd off to the side of the way, 30 blocks from it: none either.
  assert.equal(roundCrowd(me, 69.5, 36, [{ p: { x: 100, z: -300 } }]), undefined);
  // Going to a place by them (within 24 blocks): no way round that.
  assert.equal(roundCrowd(me, 80, -440, [crowd]), undefined);
  // On the other side of them, east of the way: aside east.
  const east = roundCrowd({ x: 85, z: -472 }, 85, 36, [crowd]);
  assert.ok(east && east.dx > 0.9, `east (${east?.dx.toFixed(2)})`);
});

test('trailWalkEnd: a walk back that reached a waypoint or two and then missed is not kept to (recording 88)', () => {
  // Recording 88's calls from 07:24 to 07:33: 1 to 4 waypoints of 327 to 332 reached, then 2 or 3
  // missed, 0 to 8 blocks on, some 300 waypoints still to go.
  for (const [done, missed, moved] of [[3, 3, 8], [2, 3, 4], [1, 3, 0], [1, 2, 0], [1, 2, 1], [1, 3, 6], [4, 3, 7], [1, 3, 2], [1, 2, 5]]) {
    const end = trailWalkEnd({ toEnd: 200, done: done!, missed: missed!, moved: moved! });
    assert.deepEqual(end, { keep: false, miss: true }, `${done} reached, ${missed} missed, ${moved} blocks on`);
  }
  // A walk that went on well and ran out of time (a waypoint missed as it did, 40 blocks on): kept to.
  assert.deepEqual(trailWalkEnd({ toEnd: 90, done: 41, missed: 1, moved: 40 }), { keep: true, miss: false });
  assert.deepEqual(trailWalkEnd({ toEnd: 90, done: 20, missed: 0, moved: 30 }), { keep: true, miss: false });
  // Three in a row missed far along: shut there too.
  assert.deepEqual(trailWalkEnd({ toEnd: 90, done: 30, missed: 3, moved: 50 }), { keep: false, miss: true });
  // At the trail's end: done with it, no miss.
  assert.deepEqual(trailWalkEnd({ toEnd: 4, done: 12, missed: 3, moved: 2 }), { keep: false, miss: false });
  // No waypoint reached: not kept; a miss only from about where it set off (as before).
  assert.deepEqual(trailWalkEnd({ toEnd: 90, done: 0, missed: 3, moved: 1 }), { keep: false, miss: true });
  assert.deepEqual(trailWalkEnd({ toEnd: 90, done: 0, missed: 0, moved: 12 }), { keep: false, miss: false });
});
