import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { createRequire } from 'node:module';
import { isWaterBlock, readAir } from '../../src/bot/water.js';

const require = createRequire(import.meta.url);
const Block = require('prismarine-block')('1.21.4');

test('water, water plants and waterlogged blocks hold water; dry blocks do not', () => {
  assert.ok(isWaterBlock(Block.fromProperties('water', { level: 0 }, 0)));
  assert.ok(isWaterBlock(Block.fromProperties('seagrass', {}, 0)));
  // Lush caves: a big dripleaf standing in a pool.
  assert.ok(isWaterBlock(Block.fromProperties('big_dripleaf', { waterlogged: true, facing: 'north', tilt: 'none' }, 0)));
  assert.ok(isWaterBlock(Block.fromProperties('oak_slab', { type: 'bottom', waterlogged: true }, 0)));
  assert.ok(!isWaterBlock(Block.fromProperties('oak_slab', { type: 'bottom', waterlogged: false }, 0)));
  assert.ok(!isWaterBlock(Block.fromProperties('stone', {}, 0)));
  assert.ok(!isWaterBlock(null));
});

test('impossible air readings count as full air', () => {
  const bot = (oxygenLevel: number | undefined) => ({ oxygenLevel }) as unknown as Bot;
  assert.equal(readAir(bot(7)), 7);
  assert.equal(readAir(bot(400)), 20);
  assert.equal(readAir(bot(undefined)), 20);
});
