import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { blindFight, fortressSpawner, legIntoZone, spawnerInSight } from '../../src/skills/nether.js';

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

test('blindFight: a fight with a blaze behind a wall that came to nothing, neither side hurt (recording 69)', () => {
  assert.equal(blindFight('Could not get within reach of the blaze (closest 4.9 blocks): it is passed over for 2 minutes; another blaze, or somewhere else (health 19/20)', 19, 19), true);
  assert.equal(blindFight('Fought blaze but it is still alive (health 19/20, was 19)', 19, 19), true);
  // A shot, a hit taken, or a kill: a real fight.
  assert.equal(blindFight('Fought blaze but it is still alive (health 19/20, was 19, 2 shots)', 19, 19), false);
  assert.equal(blindFight('Fought blaze but it is still alive (health 15/20, was 19)', 19, 15), false);
  assert.equal(blindFight('Killed blaze (health 19/20)', 19, 19), false);
});

test('spawnerInSight: the point over the cage seen from the eyes, not through the room wall', () => {
  const blocks = new Set<string>();
  const walled = (wall: boolean) => {
    blocks.clear();
    blocks.add('0,70,6'); // the cage
    if (wall) for (let x = -3; x <= 3; x++) for (let y = 69; y <= 72; y++) blocks.add(`${x},${y},3`);
    return {
      entity: { position: new Vec3(0.5, 69, 0.5) },
      world: {
        raycast(from: Vec3, dir: Vec3, range: number) {
          for (let t = 0; t <= range; t += 0.05) {
            const c = from.plus(dir.scaled(t)).floored();
            if (blocks.has(`${c.x},${c.y},${c.z}`)) return { position: c };
          }
          return null;
        },
      },
    } as unknown as Bot;
  };
  assert.equal(spawnerInSight(walled(false), new Vec3(0, 70, 6)), true);
  assert.equal(spawnerInSight(walled(true), new Vec3(0, 70, 6)), false);
});
