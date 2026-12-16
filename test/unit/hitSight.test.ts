import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { boxPoints, installHitSightGuard, wallInTheWay } from '../../src/bot/hitSight.js';

/** A bot in a world of whole stone cells, its raycast stepping along the ray (enough for a test). */
function botIn(solid: Set<string>, at = new Vec3(0.5, 64, 0.5)) {
  const hits: number[] = [];
  const raycast = (from: Vec3, dir: Vec3, range: number) => {
    for (let t = 0; t <= range; t += 0.01) {
      const p = from.plus(dir.scaled(t)).floored();
      if (solid.has(`${p.x},${p.y},${p.z}`)) return { name: 'stone', position: p };
    }
    return null;
  };
  const bot = {
    entity: { position: at, height: 1.8 },
    world: { raycast },
    attack: (t: { id: number }) => hits.push(t.id),
  };
  return { bot, hits };
}

const zombie = (x: number, z: number, id = 1) => ({ id, name: 'zombie', position: new Vec3(x, 64, z), width: 0.6, height: 1.95 });

test('boxPoints: the first point is the one of the box nearest the eye, just inside it', () => {
  const [near] = boxPoints({ x: 0.5, y: 65.62, z: 0.5 }, zombie(2.5, 0.5));
  assert.ok(Math.abs(near!.x - 2.25) < 1e-9, `x ${near!.x}`);
  assert.equal(near!.z, 0.5);
  assert.ok(Math.abs(near!.y - 65.62) < 1e-9);
});

test('a zombie behind a wall a block thick is not hit; one in the open is', () => {
  const wall = new Set<string>();
  for (let y = 64; y <= 66; y++) for (let z = -1; z <= 1; z++) wall.add(`1,${y},${z}`);
  const { bot, hits } = botIn(wall);
  installHitSightGuard(bot as never);
  assert.equal(wallInTheWay(bot as never, zombie(2.5, 0.5))?.name, 'stone');
  (bot.attack as (t: unknown) => void)(zombie(2.5, 0.5, 1));
  assert.deepEqual(hits, [], 'held: the wall takes the swing');
  // Another one on the bot's side of the wall, two blocks off along it: in the open.
  (bot.attack as (t: unknown) => void)(zombie(0.5, 2.5, 2));
  assert.deepEqual(hits, [2]);
});

test('one seen through a gap at eye height is hit, as a player hits through a window', () => {
  const wall = new Set<string>();
  for (const y of [64, 66]) for (let z = -1; z <= 1; z++) wall.add(`1,${y},${z}`);
  const { bot, hits } = botIn(wall);
  installHitSightGuard(bot as never);
  (bot.attack as (t: unknown) => void)(zombie(2.5, 0.5, 3));
  assert.deepEqual(hits, [3]);
});

test('from the top of a pillar three high, a zombie at its foot is hit over the edge', () => {
  // The bot stands on the pillar (cells y 64 to 66 at x 0, z 0), feet at y 67; the zombie hugs the
  // pillar's side, its near side and middle hidden behind the pillar's top edge, the top of its head not.
  const pillar = new Set(['0,64,0', '0,65,0', '0,66,0']);
  const { bot, hits } = botIn(pillar, new Vec3(0.5, 67, 0.5));
  installHitSightGuard(bot as never);
  (bot.attack as (t: unknown) => void)(zombie(1.31, 0.5, 6));
  assert.deepEqual(hits, [6]);
});

test('the dragon, and a target with no position (one of its parts), are let through', () => {
  const wall = new Set<string>();
  for (let y = 60; y <= 70; y++) for (let z = -3; z <= 3; z++) wall.add(`1,${y},${z}`);
  const { bot, hits } = botIn(wall);
  installHitSightGuard(bot as never);
  (bot.attack as (t: unknown) => void)({ id: 4, name: 'ender_dragon', position: new Vec3(3, 64, 0), width: 16, height: 8 });
  (bot.attack as (t: unknown) => void)({ id: 5 });
  assert.deepEqual(hits, [4, 5]);
});
