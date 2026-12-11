import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { isWaterBlock, readAir, trackAir } from '../../src/bot/water.js';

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

test("the bot's air is its own, not a nearby dolphin's", () => {
  const client = new EventEmitter();
  const bot = Object.assign(new EventEmitter(), {
    _client: client,
    entity: { id: 7 },
    registry: { entitiesByName: { player: { metadataKeys: ['shared_flags', 'air_supply'] } } },
    oxygenLevel: 20,
  }) as unknown as Bot;
  trackAir(bot);
  const meta = (entityId: number, value: number) => client.emit('entity_metadata', { entityId, metadata: [{ key: 1, value }] });
  meta(12, 4290); // a dolphin under water
  (bot as unknown as { oxygenLevel: number }).oxygenLevel = 286; // mineflayer copies it over
  assert.equal(readAir(bot), 20);
  assert.equal(bot.oxygenLevel, 20);
  meta(7, 60); // the bot itself, four seconds of air left
  assert.equal(readAir(bot), 4);
  meta(12, -20); // a mob drowning next to it
  assert.equal(bot.oxygenLevel, 4);
  meta(7, -10);
  assert.equal(readAir(bot), 0);
  bot.emit('respawn');
  assert.equal(readAir(bot), 20);
});
