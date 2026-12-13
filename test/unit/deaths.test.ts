import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { DeathTracker, worthFetching } from '../../src/reflex/deaths.js';
import { deathSpot } from '../../src/bot/deathSpot.js';

const require = createRequire(import.meta.url);
const mcData = require('minecraft-data')('1.21.4');

/** A bot that can carry a bag, die and respawn: the events the tracker listens to. */
function fakeBot() {
  const bot = new EventEmitter() as unknown as Bot & EventEmitter & { bag: Array<{ name: string; count: number }> };
  const b = bot as unknown as Record<string, unknown>;
  b.bag = [];
  b.registry = mcData;
  b._client = new EventEmitter();
  b.health = 20;
  b.entity = { id: 1, position: new Vec3(100, 64, 100), isInLava: false };
  b.oxygenLevel = 20;
  b.food = 20;
  b.game = { dimension: 'overworld', minY: -64 };
  b.inventory = { items: () => (b.bag as Array<{ name: string; count: number }>), slots: [] };
  b.blockAt = () => ({ name: 'grass_block', boundingBox: 'block' });
  return bot;
}

async function die(bot: ReturnType<typeof fakeBot>, tracker: DeathTracker, at: Vec3) {
  (bot.entity as unknown as { position: Vec3 }).position = at;
  tracker.sample();
  tracker.sample();
  bot.emit('death');
  bot.bag = [];
  (bot.entity as unknown as { position: Vec3 }).position = new Vec3(0, 64, 0);
  bot.emit('spawn');
  await new Promise((r) => setTimeout(r, 1600));
}

test('deaths: a second death with nothing worth fetching keeps the spot where the gear lies (recording 48)', async () => {
  const bot = fakeBot();
  const notes: string[] = [];
  const tracker = new DeathTracker(bot, { turn: () => 1, record: () => {}, note: (t) => notes.push(t), log: () => {} });
  // First death with the iron pickaxe and chestplate.
  bot.bag = [{ name: 'iron_pickaxe', count: 1 }, { name: 'iron_chestplate', count: 1 }, { name: 'cobblestone', count: 64 }];
  await die(bot, tracker, new Vec3(-50, 64, -26));
  assert.deepEqual([deathSpot(bot)?.pos.x, deathSpot(bot)?.pos.z], [-50, -26]);
  // Second death, empty-handed: the first spot stays, and the note says where it is.
  bot.bag = [];
  await die(bot, tracker, new Vec3(0, 61, 36));
  assert.deepEqual([deathSpot(bot)?.pos.x, deathSpot(bot)?.pos.z], [-50, -26]);
  assert.match(notes.at(-1)!, /items from the death before still lie at \(-50, 64, -26\)/);
  // A third, with a wooden pickaxe and planks just made: still the first spot.
  bot.bag = [{ name: 'wooden_pickaxe', count: 1 }, { name: 'oak_planks', count: 3 }, { name: 'dirt', count: 5 }];
  await die(bot, tracker, new Vec3(10, 62, 40));
  assert.deepEqual([deathSpot(bot)?.pos.x, deathSpot(bot)?.pos.z], [-50, -26]);
  // A death with gear again: that spot now.
  bot.bag = [{ name: 'stone_sword', count: 1 }, { name: 'cooked_beef', count: 4 }];
  await die(bot, tracker, new Vec3(20, 63, 50));
  assert.deepEqual([deathSpot(bot)?.pos.x, deathSpot(bot)?.pos.z], [20, 50]);
});

test('deaths: what is worth the walk back', () => {
  assert.equal(worthFetching({}), false);
  assert.equal(worthFetching({ cobblestone: 64, dirt: 12, wooden_pickaxe: 1, oak_planks: 4, crafting_table: 1 }), false);
  assert.equal(worthFetching({ dirt: 3, iron_ingot: 1 }), true);
  assert.equal(worthFetching({ stone_pickaxe: 1 }), true);
  // The Nether's common blocks are not worth it either (recording 50's second death); gold nuggets are.
  assert.equal(worthFetching({ netherrack: 191, warped_wart_block: 5, magma_block: 4, quartz: 3, basalt: 8, blackstone: 4, crimson_stem: 2, cracked_polished_blackstone_bricks: 4 }), false);
  assert.equal(worthFetching({ netherrack: 64, gold_nugget: 20 }), true);
});
