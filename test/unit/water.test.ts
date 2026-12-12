import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { isWaterBlock, readAir, trackAir } from '../../src/bot/water.js';
import { rankSources } from '../../src/skills/advanced.js';
import { Vec3 } from 'vec3';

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

test('rankSources: a pond 25 blocks off beats cave water 18 blocks down, and buried water goes last', () => {
  const here = new Vec3(0.5, 64, 0.5);
  const pond = { p: new Vec3(25, 62, 0), open: true };
  const aquifer = { p: new Vec3(2, 50, 8), open: true }; // 16 blocks off in a straight line, the pond 25
  const cave = { p: new Vec3(4, 46, 19), open: true };
  const buried = { p: new Vec3(3, 63, 3), open: false };
  const bank = { p: new Vec3(6, 63, 0), open: true };
  const order = rankSources(here, [cave, aquifer, buried, pond]).map((s) => s.p.toString());
  assert.deepEqual(order, [pond.p, aquifer.p, cave.p, buried.p].map(String));
  assert.equal(rankSources(here, [pond, bank])[0], bank, 'the nearer pond, a block below the bank');
});
