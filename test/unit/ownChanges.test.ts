import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { installOwnChangeFilter, isPlannedChange } from '../../src/bot/ownChanges.js';

const blk = (x: number, y: number, z: number, name: string, boundingBox: string) => ({ position: new Vec3(x, y, z), name, boundingBox });

test('isPlannedChange: the pathfinder\'s own dig and placement once each, nothing else', () => {
  const own = new Map<string, { at: number; dig: boolean }>();
  own.set('1,2,3', { at: 1000, dig: true });
  own.set('4,5,6', { at: 1000, dig: false });
  // A cell nobody marked.
  assert.equal(isPlannedChange(own, blk(9, 9, 9, 'stone', 'block'), blk(9, 9, 9, 'air', 'empty'), 1500), false);
  // A dig that left lava or water in the cell is no planned change; it stays marked.
  assert.equal(isPlannedChange(own, blk(1, 2, 3, 'stone', 'block'), blk(1, 2, 3, 'lava', 'empty'), 1500), false);
  // The dig that left air: passed over once.
  assert.equal(isPlannedChange(own, blk(1, 2, 3, 'stone', 'block'), blk(1, 2, 3, 'air', 'empty'), 1500), true);
  assert.equal(isPlannedChange(own, blk(1, 2, 3, 'air', 'empty'), blk(1, 2, 3, 'gravel', 'block'), 1600), false);
  // A placement that went in, and one past its 30 s.
  assert.equal(isPlannedChange(own, blk(4, 5, 6, 'air', 'empty'), blk(4, 5, 6, 'netherrack', 'block'), 2000), true);
  own.set('7,8,9', { at: 1000, dig: false });
  assert.equal(isPlannedChange(own, blk(7, 8, 9, 'air', 'empty'), blk(7, 8, 9, 'netherrack', 'block'), 40_000), false);
  assert.equal(own.size, 0);
});

test('installOwnChangeFilter: an unfinished search goes on past its own block; a finished plan starts over', async () => {
  const bot = new EventEmitter() as EventEmitter & Record<string, unknown>;
  let building = false;
  bot.pathfinder = { isMining: () => false, isBuilding: () => building };
  bot.dig = async () => {};
  bot.placeBlock = async () => {};
  const resets: string[] = [];
  // Stands in for the pathfinder's own listener, found by the reason it gives.
  bot.on('blockUpdate', (_o: unknown, n: { name: string }) => resets.push(`block_updated ${n.name}`));
  installOwnChangeFilter(bot as never);
  assert.equal(bot.listenerCount('blockUpdate'), 1);
  const put = async (x: number) => {
    building = true;
    await (bot.placeBlock as (r: object, f: Vec3) => Promise<void>)({ position: new Vec3(x, 63, 0) }, new Vec3(0, 1, 0));
    building = false;
    bot.emit('blockUpdate', blk(x, 64, 0, 'air', 'empty'), blk(x, 64, 0, 'netherrack', 'block'));
  };
  // A part-way plan: its block put down is passed over, someone else's is not.
  bot.emit('path_update', { status: 'partial', path: [] });
  await put(1);
  assert.deepEqual(resets, []);
  bot.emit('blockUpdate', blk(5, 64, 0, 'air', 'empty'), blk(5, 64, 0, 'cobblestone', 'block'));
  assert.deepEqual(resets, ['block_updated cobblestone']);
  // The search ended: its own blocks start it over again.
  bot.emit('path_update', { status: 'success', path: [] });
  await put(2);
  assert.deepEqual(resets, ['block_updated cobblestone', 'block_updated netherrack']);
  // A new part-way search after a reset: passed over again; after the walk stopped, not.
  bot.emit('path_update', { status: 'partial', path: [] });
  await put(3);
  assert.equal(resets.length, 2);
  bot.emit('path_stop');
  await put(4);
  assert.equal(resets.length, 3);
});
