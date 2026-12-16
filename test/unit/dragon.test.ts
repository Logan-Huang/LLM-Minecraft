import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { aimPoint, atPerch, clearOfHead, dragonCost, dragonParts, fountainTop, gap, headDir, headWays, inPerchReach, touched } from '../../src/bot/dragon.js';
import { EventEmitter } from 'node:events';
import { dodgeSpot, FireballWatch, landingPlan, partInReach, perchSpot, REACH } from '../../src/skills/end.js';
import { STRIKE_REACH } from '../../src/reflex/behaviours.js';

// The exit portal as the game builds it, origin (0, 64, 0): a bedrock floor at 63 within 2.5 of the
// middle (the portal itself, empty while the dragon lives, at 64), a bedrock rim at 64 out to 3.5,
// end stone round it at 64 and below, the pillar from 64 to 67 with torches on its sides at 66.
function podium(): (p: Vec3) => { name: string; boundingBox: string } {
  return (p) => {
    const r = Math.hypot(p.x + 0.5 - 0.5, p.z + 0.5 - 0.5);
    if (p.x === 0 && p.z === 0 && p.y >= 64 && p.y <= 67) return { name: 'bedrock', boundingBox: 'block' };
    if (p.y === 66 && Math.abs(p.x) + Math.abs(p.z) === 1) return { name: 'wall_torch', boundingBox: 'empty' };
    if (r < 2.5) return p.y <= 63 ? { name: 'bedrock', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
    return p.y <= 64 ? { name: r < 3.5 ? 'bedrock' : 'end_stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
  };
}

const botAt = (me: Vec3, entities: Record<string, unknown> = {}) => ({ entity: { position: me }, entities, blockAt: podium(), world: {} }) as unknown as Bot;

test('the reach for a hit on the dragon is the fight reflex\'s', () => {
  assert.equal(REACH, STRIKE_REACH);
});

test('the dragon\'s parts sit where the server puts them; head and neck hurt within a block of their boxes', () => {
  const d = new Vec3(0.5, 68, 0.5);
  const p = dragonParts(d, { x: 0, z: 1 }, true);
  assert.deepEqual([p.head.min.x, p.head.max.x, p.head.min.z, p.head.max.z, p.head.min.y, p.head.max.y], [0, 1, 6.5, 7.5, 67, 68]);
  assert.deepEqual([p.neck.min.z, p.neck.max.z, p.neck.min.y, p.neck.max.y], [4.5, 7.5, 67, 70]);
  assert.deepEqual([p.body.min.z, p.body.max.z, p.body.min.y, p.body.max.y], [-1.5, 3.5, 68, 71]);
  // Recording-like: a dragon facing north-east, a player on the ground 2.2 out under its neck is touched.
  const ne = { x: Math.SQRT1_2, z: Math.SQRT1_2 };
  const slant = dragonParts(d, ne, true);
  assert.equal(touched(new Vec3(d.x + 1.56, 65, d.z + 1.56), slant, 0), true);
  // Right under its middle nothing touches, whichever way it turns; nor in the pit below the ground.
  assert.equal(clearOfHead(new Vec3(1.5, 65, 0.5), d), true);
  assert.equal(clearOfHead(new Vec3(2.5, 64, 2.5), d), true);
  assert.equal(clearOfHead(new Vec3(2.5, 65, 2.5), d), false);
  for (let a = 0; a < 2 * Math.PI; a += Math.PI / 36) assert.equal(touched(new Vec3(1.5, 65, 0.5), dragonParts(d, headDir(a), true), 0), false, `yaw ${a}`);
});

test('the head is out of vanilla reach from under the neck, where the old spot stood; the body is in reach', () => {
  const d = new Vec3(0.5, 68, 0.5);
  const p = dragonParts(d, { x: 0, z: 1 }, true);
  const eye = new Vec3(0.5, 65 + 1.62, 3);
  assert.ok(gap(eye, p.head) > REACH, `${gap(eye, p.head)}`);
  assert.equal(partInReach(eye, p), 'body');
  // Beside the head, clear of the neck: the head.
  assert.equal(partInReach(new Vec3(3.4, 66.62, 7), p), 'head');
});

test('a hit is aimed along a clear line: past a torch on the pillar, or not at all', () => {
  const box = { min: new Vec3(-2, 68, -2), max: new Vec3(3, 71, 3) };
  const eye = new Vec3(1.5, 65.62, 0.5);
  const torch = { min: new Vec3(1, 66.19, 0.34), max: new Vec3(1.31, 66.81, 0.66) };
  const clear = (a: Vec3, b: Vec3) => {
    for (let t = 0; t <= 1; t += 0.01) {
      const q = a.plus(b.minus(a).scaled(t));
      if (q.x > torch.min.x && q.x < torch.max.x && q.y > torch.min.y && q.y < torch.max.y && q.z > torch.min.z && q.z < torch.max.z) return false;
    }
    return true;
  };
  const aim = aimPoint(eye, box, clear)!;
  assert.ok(Math.abs(aim.x - 1.5) < 1e-9 && Math.abs(aim.y - 68.2) < 1e-9, `straight up: ${aim}`);
  assert.equal(aimPoint(eye, box, () => false), undefined);
});

test('on the perch the bot goes into the empty portal under it to hit the body, not onto the ground under its neck', () => {
  const d = new Vec3(0.5, 68, 0.5);
  const s = perchSpot(botAt(new Vec3(12.5, 65, 0.5)), d, { x: 0, z: 1 }, 6)!;
  assert.ok(s, 'a spot');
  assert.equal(s.part, 'body');
  assert.equal(s.under, true);
  assert.equal(s.at.y, 64);
  assert.ok(Math.hypot(s.at.x + 0.5 - 0.5, s.at.z + 0.5 - 0.5) < 2.5, `${s.at}`);
  // Sat half a block low on the pillar, the pit is no longer below its neck: only right under its middle.
  const low = perchSpot(botAt(new Vec3(12.5, 65, 0.5)), new Vec3(0.5, 67.3, 0.5), { x: 0, z: 1 }, 6)!;
  assert.equal(low.under, true);
  assert.ok(Math.hypot(low.at.x, low.at.z) <= 1.01, `${low.at}`);
  // Which way it faces not known: still the pit, near its middle.
  const blind = perchSpot(botAt(new Vec3(-12.5, 65, 0.5)), d, undefined, 5)!;
  assert.equal(blind.under, true);
  assert.equal(blind.at.y, 64);
  // Breath over the whole pit and round it: nowhere.
  const cloud = { id: 9, name: 'area_effect_cloud', position: new Vec3(0.5, 64, 0.5), metadata: { 8: 7 } };
  assert.equal(perchSpot(botAt(new Vec3(12.5, 65, 0.5), { 9: cloud }), d, { x: 0, z: 1 }, 6), undefined);
});

test('sitting, the bot stands only right under its middle unless the way it faces is fixed; never up by where it sits', () => {
  // Low on the pillar, breath over the pit round the pillar: the cells under its middle are out.
  const d = new Vec3(0.5, 67.3, 0.5);
  const cloud = { id: 9, name: 'area_effect_cloud', position: new Vec3(0.5, 64, 0.5), metadata: { 8: 2 } };
  const bot = botAt(new Vec3(-12.5, 65, 0.5), { 9: cloud });
  // Scanning (it turns to face the bot): nowhere, not a spot beside it that its head comes round to.
  assert.equal(perchSpot(bot, d, { x: 0, z: 1 }, 6), undefined);
  // Breathing ahead of it, the way it faces fixed: still no spot out from under it for its body.
  const fixed = perchSpot(bot, d, { x: 0, z: 1 }, 5, { facingFixed: true });
  assert.ok(!fixed || (fixed.part === 'head' && !fixed.under), `${fixed?.at} ${fixed?.part}`);
  // Still high as it comes down, its body out of reach from the pit and the ground: not on top of
  // the pillar either (a bench bot stood on its own blocks there and was hit to death).
  assert.equal(perchSpot(botAt(new Vec3(12.5, 65, 0.5)), new Vec3(0.5, 69.5, 0.5), { x: 0, z: 1 }, 6), undefined);
  // Sat off the middle: a spot within reach of right under it.
  const off = perchSpot(botAt(new Vec3(12.5, 65, 0.5)), new Vec3(-0.5, 67.2, 1.5), { x: 1, z: 0 }, 6)!;
  assert.equal(off.under, true);
  assert.ok(Math.hypot(off.at.x + 0.5 - -0.5, off.at.z + 0.5 - 1.5) <= 5.5 - 2.8 * Math.SQRT2 + 1e-9, `${off.at}`);
});

test('walks are charged for spots the head or neck would touch, not for the pit under the perch', () => {
  const md: unknown[] = [];
  md[16] = 6;
  const dragon = { id: 5, name: 'ender_dragon', position: new Vec3(0.5, 68, 0.5), yaw: 0, metadata: md };
  const cost = dragonCost(botAt(new Vec3(10, 65, 0), { 5: dragon }));
  assert.equal(cost(0, 65, 5), 60);
  assert.equal(cost(1, 64, 0), 0);
  assert.equal(cost(10, 65, 10), 0);
});

test('sitting, walks keep off its head both ways it may point: the yaw seen, and (scanning or roaring) the way to the bot (late chain 10)', () => {
  const md: unknown[] = [];
  md[16] = 7;
  // Its yaw says its head points east; the bot is 16 blocks north, walking in.
  const dragon = { id: 5, name: 'ender_dragon', position: new Vec3(0.5, 68, 0.5), yaw: Math.PI / 2, metadata: md };
  assert.deepEqual(
    [headDir(dragon.yaw).x, headDir(dragon.yaw).z].map((v) => Math.round(v * 100) / 100),
    [1, 0],
  );
  const me = new Vec3(0.5, 65, -15.5);
  const cost = dragonCost(botAt(me, { 5: dragon }));
  // Where its head would be facing the bot, on the ground 6 out: charged while it roars.
  assert.equal(cost(0, 65, -7), 60);
  // Its yaw's way, and 18 degrees off it (the yaw seen is a few degrees out at times).
  assert.equal(cost(6, 65, 0), 60);
  assert.equal(cost(6, 65, 2), 60);
  // Behind it, and the pit under its middle: free.
  assert.equal(cost(-7, 65, 0), 0);
  assert.equal(cost(1, 64, 0), 0);
  // Breathing, the way it faces is fixed (the flame shows it): the yaw's way only.
  md[16] = 5;
  const fixed = dragonCost(botAt(me, { 5: dragon }));
  assert.equal(fixed(0, 65, -7), 0);
  assert.equal(fixed(6, 65, 0), 60);
  assert.equal(headWays(dragon, 5, me).length, 3);
  assert.equal(headWays(dragon, 7, me).length, 6);
  // Flying: the yaw's way alone.
  assert.equal(headWays(dragon, 0, me).length, 1);
});

test('coming down, the bot plans for the low seat: from the pit over to the pillar, not 4 out where its head reached', () => {
  const top = new Vec3(0, 67, 0);
  // A bench bot waited at (3, 64, 3), under it for a seat a block over the top bedrock; it sat level
  // with the bedrock, and its head hit the bot there 4.3 to 4.9 from its middle.
  const pit = new Vec3(3.5, 64, 3.5);
  assert.equal(clearOfHead(pit, new Vec3(0.5, 68, 0.5), 0.05), true);
  assert.equal(clearOfHead(pit, new Vec3(0.5, 67, 0.5), 0.05), false);
  // Still in the pit as it comes in close: keep to the plan (over to the pillar), not up over the rim.
  const near = new Vec3(8, 75, 3);
  assert.equal(landingPlan(pit, near, top), true);
  const s = perchSpot(botAt(pit), new Vec3(0.5, 67, 0.5), undefined, 6)!;
  assert.equal(s.under, true);
  assert.equal(s.at.y, 64);
  assert.ok(Math.hypot(s.at.x + 0.5 - 0.5, s.at.z + 0.5 - 0.5) <= 1.5, `${s.at}`);
  assert.equal(clearOfHead(s.at.offset(0.5, 0, 0.5), new Vec3(0.5, 67, 0.5), 0.05), true);
  // On the ground over the rim with it close: keep clear; with it well out: go in.
  const rim = new Vec3(4.5, 65, 0.5);
  assert.equal(landingPlan(rim, near, top), false);
  assert.equal(landingPlan(rim, new Vec3(30, 90, 0), top), true);
  // Right beside the pillar on the pit floor: under the low seat too.
  assert.equal(landingPlan(new Vec3(1.5, 64, 0.5), near, top), true);
});

test('a fireball fired at the bot: a step 6 blocks off its line, on ground, the side away from breath', () => {
  const me = new Vec3(13.5, 65, 0.5);
  // Fired from high over the fountain, west of the bot: off its line north or south.
  const dir = { x: me.x - -10, z: me.z - 0.5 };
  const off = (p: Vec3) => Math.abs((p.x - me.x) * dir.z - (p.z - me.z) * dir.x) / Math.hypot(dir.x, dir.z);
  const s = dodgeSpot(botAt(me), dir, 6)!;
  assert.ok(s, 'a spot');
  assert.equal(s.y, 65);
  assert.ok(off(s) >= 5.5, `${s} ${off(s)}`);
  // A cloud on the south side (an earlier fireball's): the north side.
  const cloud = { id: 9, name: 'area_effect_cloud', position: new Vec3(13.5, 65, 6.5), metadata: { 8: 3 } };
  const n = dodgeSpot(botAt(me, { 9: cloud }), dir, 6)!;
  assert.ok(n.z < me.z - 5, `${n}`);
  // Down in the pit by the pillar, fired at from the south: out over the rim onto the ground or
  // along the pit floor, never into the pillar.
  const pit = dodgeSpot(botAt(new Vec3(1.5, 64, 0.5)), { x: 0, z: -1 }, 6)!;
  assert.ok(pit && Math.abs(pit.x - 1.5) >= 5.5, `${pit}`);
});

test('the fireball sidestep: a way out of a cloud the bot is at the edge of, never further into it', () => {
  // A bench run: an earlier fireball's cloud 2 blocks west of the bot, the next fired from up to the
  // east. Every line straight to the side began in the cloud: "nowhere to step to", 8 health lost.
  const me = new Vec3(9.5, 65, 11.5);
  const cloud = { id: 9, name: 'area_effect_cloud', position: new Vec3(7.5, 65, 11.5), metadata: { 8: 3 } };
  const dir = { x: me.x - 16, z: me.z - 14 };
  const s = dodgeSpot(botAt(me, { 9: cloud }), dir, 6)!;
  assert.ok(s, 'a spot');
  const fromCloud = (p: Vec3) => Math.hypot(p.x - cloud.position.x, p.z - cloud.position.z);
  assert.ok(fromCloud(s) > 3 + 1.5, `out of the cloud: ${s} ${fromCloud(s)}`);
  assert.ok(Math.hypot(s.x - me.x, s.z - me.z) >= 4, `away from where it is aimed: ${s}`);
  // Right in the middle of a cloud with only its far side open: no way through the middle.
  const mid = new Vec3(7.5, 65, 11.5);
  const t = dodgeSpot(botAt(mid, { 9: cloud }), { x: 0, z: 1 }, 6);
  if (t) assert.ok(fromCloud(t) > 3 + 1.5, `${t}`);
  // Open ground, no clouds: still straight off the line.
  const off = (p: Vec3) => Math.abs((p.x - me.x) * dir.z - (p.z - me.z) * dir.x) / Math.hypot(dir.x, dir.z);
  const o = dodgeSpot(botAt(me), dir, 6)!;
  assert.ok(off(o) >= 5.5, `${o} ${off(o)}`);
});

test('the fireball watch: one fired is given once; a strafe ending unseen counts, not after one seen', async () => {
  const bot = Object.assign(new EventEmitter(), { entity: { position: new Vec3(13.5, 65, 0.5) }, entities: {} as Record<string, unknown> }) as unknown as Bot;
  const watch = new FireballWatch(bot);
  try {
    bot.emit('entitySpawn', { name: 'dragon_fireball', position: new Vec3(-10, 90, 0.5) } as never);
    const inc = watch.take()!;
    assert.ok(inc && inc.dir.x > 0 && Math.abs(inc.dir.z) < 1e-9, 'its way, from where it was fired to the bot');
    assert.equal(watch.take(), undefined, 'given once');
    // A draw for a shot ends as one is fired.
    const ctx = { signal: new AbortController().signal } as never;
    const shot = watch.draw(ctx) as unknown as { signal: AbortSignal };
    bot.emit('entitySpawn', { name: 'dragon_fireball', position: new Vec3(-10, 90, 0.5) } as never);
    assert.ok(shot.signal.aborted, 'the draw put down');
    watch.take();
    // Its strafe ends (phase 1 to 0) just after: no second one.
    const dragon = { name: 'ender_dragon', position: new Vec3(-20, 90, 0.5), metadata: Object.assign([], { 16: 1 }) };
    (bot as unknown as { entities: Record<string, unknown> }).entities[1] = dragon;
    await new Promise((r) => setTimeout(r, 450));
    dragon.metadata = Object.assign([], { 16: 0 });
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(watch.take(), undefined, 'not again for the one seen');
  } finally {
    watch.dispose();
  }
  // With none seen, a strafe that ends counts as one fired from where the dragon was.
  const bot2 = Object.assign(new EventEmitter(), { entity: { position: new Vec3(13.5, 65, 0.5) }, entities: {} as Record<string, unknown> }) as unknown as Bot;
  const watch2 = new FireballWatch(bot2);
  try {
    const dragon = { name: 'ender_dragon', position: new Vec3(-20, 90, 0.5), metadata: Object.assign([], { 16: 1 }) };
    (bot2 as unknown as { entities: Record<string, unknown> }).entities[1] = dragon;
    await new Promise((r) => setTimeout(r, 450));
    dragon.metadata = Object.assign([], { 16: 0 });
    await new Promise((r) => setTimeout(r, 450));
    const inc = watch2.take()!;
    assert.ok(inc && inc.from.x === -20, `${JSON.stringify(inc)}`);
  } finally {
    watch2.dispose();
  }
});

test('the fireball watch: after a sidestep, stands till the fireball is down, or another is fired', async () => {
  const bot = Object.assign(new EventEmitter(), { entity: { position: new Vec3(13.5, 65, 0.5) }, entities: {} as Record<string, unknown> }) as unknown as Bot;
  const watch = new FireballWatch(bot);
  const ctx = { bot, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: () => {} } as never;
  try {
    let t = Date.now();
    await watch.holdUntilLanded(ctx, t - 3000);
    let took = Date.now() - t;
    assert.ok(took >= 400 && took < 1000, `held ${took} ms for one fired 3 s before`);
    t = Date.now();
    setTimeout(() => bot.emit('entitySpawn', { name: 'dragon_fireball', position: new Vec3(-10, 90, 0.5) } as never), 300);
    await watch.holdUntilLanded(ctx, t);
    took = Date.now() - t;
    assert.ok(took >= 250 && took < 900, `another fired 300 ms in: held ${took} ms`);
    assert.ok(watch.pending() && watch.take() && !watch.pending(), 'the new one is there to step from');
  } finally {
    watch.dispose();
  }
});

test('perch reach: a ring round the fountain out to about 9 blocks; not past it, not high above it', () => {
  const end = { entity: { position: new Vec3(10, 65, 0) }, entities: {}, blockAt: podium(), game: { dimension: 'the_end' } } as unknown as Bot;
  assert.equal(fountainTop(end), 67);
  assert.equal(fountainTop({ ...end, game: { dimension: 'overworld' } } as unknown as Bot), undefined);
  // A late chain's pour spot, 5.7 blocks from the middle on the ground round the pit: the head,
  // turned to it, took the bot from 20 health to dead in 3 s.
  assert.equal(inPerchReach(new Vec3(-3.5, 65, -4.5), 67), true);
  assert.equal(inPerchReach(new Vec3(8.5, 65, 0.5), 67), true);
  assert.equal(inPerchReach(new Vec3(10.5, 65, 0.5), 67), false);
  assert.equal(inPerchReach(new Vec3(0.5, 65, -9.5), 67), false);
  // Well up over it (a tower): over its neck.
  assert.equal(inPerchReach(new Vec3(5.5, 72, 0.5), 67), false);
  // Coming down, sitting, rising: on the perch; circling, strafing, charging: not.
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 10].filter((ph) => atPerch(ph)), [2, 3, 4, 5, 6, 7]);
  assert.equal(atPerch(undefined), false);
});
