import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { farInSight } from '../../src/skills/base.js';

/**
 * Flat grass at y 63 with the bot at the origin; `blocks` puts named blocks at given positions. The
 * fake findBlocks returns every placed block of the asked-for ids within range, nearest first.
 */
function world(blocks: Record<string, string>) {
  const ids: Record<string, number> = { oak_log: 1, oak_leaves: 2, iron_ore: 3, stone: 4, water: 5 };
  const at = (p: Vec3) => blocks[`${p.x},${p.y},${p.z}`] ?? (p.y <= 63 ? 'grass_block' : 'air');
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt: (p: Vec3) => ({ name: at(p.floored()), position: p }),
    findBlocks: ({ matching, maxDistance }: { matching: number[]; maxDistance: number }) =>
      Object.entries(blocks)
        .filter(([, n]) => matching.includes(ids[n]!))
        .map(([k]) => new Vec3(...(k.split(',').map(Number) as [number, number, number])))
        .filter((p) => p.distanceTo(bot.entity.position) <= maxDistance)
        .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position)),
  };
  return { bot: bot as unknown as Bot, ids };
}

function tree(blocks: Record<string, string>, x: number, z: number): void {
  for (let y = 64; y <= 68; y++) blocks[`${x},${y},${z}`] = 'oak_log';
  for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) for (let y = 67; y <= 70; y++) {
    const k = `${x + dx},${y},${z + dz}`;
    if (!blocks[k]) blocks[k] = 'oak_leaves';
  }
}

test('farInSight: a tree 90 blocks off on open ground is seen', () => {
  const blocks: Record<string, string> = {};
  tree(blocks, 0, 90);
  const { bot, ids } = world(blocks);
  const p = farInSight(bot, [ids.oak_log!], 48);
  assert.ok(p, 'seen');
  assert.equal(p!.z, 90);
  assert.equal(p!.y, 64, 'the lowest log of the trunk, the nearest');
});

test('farInSight: ore inside a hill or under water is not seen; nothing nearer than the near limit counts', () => {
  const blocks: Record<string, string> = { '0,60,80': 'iron_ore', '0,61,80': 'stone', '0,62,100': 'iron_ore', '0,63,100': 'water' };
  for (let y = 64; y <= 66; y++) blocks[`0,${y},100`] = 'water';
  const { bot, ids } = world(blocks);
  assert.equal(farInSight(bot, [ids.iron_ore!], 48), undefined);
  const near: Record<string, string> = {};
  tree(near, 0, 30);
  const w = world(near);
  assert.equal(farInSight(w.bot, [w.ids.oak_log!], 48), undefined);
});

test('farInSight: a tree a walk never got to is not seen again, nor any other log of it', () => {
  const blocks: Record<string, string> = {};
  tree(blocks, 0, 90);
  tree(blocks, 60, 90);
  const { bot, ids } = world(blocks);
  // Game 2 in a desert: the lowest log of the nearer tree left be; the log above it is the same tree.
  const p = farInSight(bot, [ids.oak_log!], 48, 128, new Set(['(0, 64, 90)']));
  assert.ok(p, 'the other tree is still seen');
  assert.equal(p!.x, 60);
  assert.equal(farInSight(bot, [ids.oak_log!], 48, 128, new Set(['(0, 64, 90)', '(60, 66, 90)'])), undefined);
});

test('skylineSeen: a log on the surface is not seen from down a mine (recording 58)', async () => {
  const { skylineSeen } = await import('../../src/skills/base.js');
  // Rock from y 0 to 60 over the bot at y -35; open sky over the bot at y 64.
  const at = (rock: boolean, y: number) =>
    ({ entity: { position: new Vec3(0.5, y, 0.5) }, blockAt: (p: Vec3) => ({ name: rock && p.y >= 0 && p.y <= 60 ? 'stone' : 'air', boundingBox: rock && p.y >= 0 && p.y <= 60 ? 'block' : 'empty' }) }) as never;
  const log = new Vec3(100, 65, 40);
  // Recording 58: at y -35 under rock, a log 117 blocks off and 100 up.
  assert.equal(skylineSeen(at(true, -35), log), false);
  // At the foot of its own open shaft, no rock overhead, still 100 blocks under it: not seen either.
  assert.equal(skylineSeen(at(false, -35), log), false);
  // Up top: seen; and on a hill's flank 20 blocks up from a valley floor.
  assert.equal(skylineSeen(at(false, 64), log), true);
  assert.equal(skylineSeen(at(false, 45), log), true);
});
