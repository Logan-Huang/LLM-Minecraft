import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { fortressSpawner, legIntoZone } from '../../src/skills/nether.js';

/** A fake findBlocks over named blocks, honouring `point` and `maxDistance` as mineflayer does. */
function world(blocks: Record<string, string>) {
  const ids: Record<string, number> = { nether_bricks: 1, nether_brick_fence: 2, polished_blackstone_bricks: 3, spawner: 4 };
  const bot = {
    entity: { position: new Vec3(0, 40, 0) },
    findBlocks: ({ matching, point, maxDistance, count }: { matching: number[]; point?: Vec3; maxDistance: number; count: number }) =>
      Object.entries(blocks)
        .filter(([, n]) => matching.includes(ids[n]!))
        .map(([k]) => new Vec3(...(k.split(',').map(Number) as [number, number, number])))
        .filter((p) => p.distanceTo(point ?? bot.entity.position) <= maxDistance)
        .slice(0, count),
  };
  return { bot: bot as unknown as Bot, fortress: [ids.nether_bricks!, ids.nether_brick_fence!] };
}

test('fortressSpawner: a blaze spawner on its brick floor counts; recording 50 bastion spawner among blackstone does not', () => {
  const blocks: Record<string, string> = { '10,40,10': 'spawner', '10,39,10': 'nether_bricks', '-30,38,0': 'spawner' };
  for (let x = -33; x <= -27; x++) blocks[`${x},37,0`] = 'polished_blackstone_bricks';
  const { bot, fortress } = world(blocks);
  assert.equal(fortressSpawner(bot, fortress, new Vec3(10, 40, 10), []), true);
  assert.equal(fortressSpawner(bot, fortress, new Vec3(-30, 38, 0), []), false, 'no nether bricks round it: a bastion');
  // One in a place marked to keep away from (brutes seen there) is left be, bricks or not.
  assert.equal(fortressSpawner(bot, fortress, new Vec3(10, 40, 10), [{ pos: new Vec3(0, 40, 0), radius: 32 }]), false);
  // Bricks 9 blocks off are another part of the fortress, not this spawner's room.
  const far = world({ '0,40,0': 'spawner', '9,40,0': 'nether_bricks' });
  assert.equal(fortressSpawner(far.bot, far.fortress, new Vec3(0, 40, 0), []), false);
});

test('legIntoZone: the fortress search turns from a bastion ahead, but may walk out of one or past it', () => {
  const bastion = [{ pos: new Vec3(40, 50, 0), radius: 32 }];
  const here = new Vec3(0, 50, 0);
  assert.equal(legIntoZone(here, 'east', bastion), true, 'east runs 16 blocks into it');
  assert.equal(legIntoZone(here, 'west', bastion), false, 'away from it');
  assert.equal(legIntoZone(here, 'north', bastion), false, 'along its edge, no closer than 32');
  // Inside it already (just ran from the brutes): out is fine, further in is not.
  const inside = new Vec3(30, 50, 0);
  assert.equal(legIntoZone(inside, 'west', bastion), false);
  assert.equal(legIntoZone(inside, 'east', bastion), true);
  assert.equal(legIntoZone(here, 'east', []), false);
});
