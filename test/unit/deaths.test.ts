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

test('deaths: burned to death half in a lava pool, isInLava false, counts as burned (side run 12)', async () => {
  const bot = fakeBot();
  const notes: string[] = [];
  const tracker = new DeathTracker(bot, { turn: () => 1, record: () => {}, note: (t) => notes.push(t), log: () => {} });
  bot.game = { dimension: 'the_nether', minY: 0 } as never;
  // The pool's top at y 31, the bot's feet at 31.87: its feet cell is lava, isInLava says no.
  (bot as unknown as { blockAt: (p: Vec3) => unknown }).blockAt = (p: Vec3) =>
    p.y < 32 ? { name: 'lava', boundingBox: 'empty' } : { name: 'air', boundingBox: 'empty' };
  bot.bag = [{ name: 'iron_sword', count: 1 }, { name: 'diamond', count: 3 }, { name: 'bucket', count: 1 }];
  bot.on('death', () => (bot as unknown as { _client: EventEmitter })._client.emit('death_combat_event', { playerId: 1, message: '' }));
  await die(bot, tracker, new Vec3(-762466.7, 31.87, -587544.3));
  assert.equal(deathSpot(bot)?.lostForGood, 'they burned in the lava');
  assert.match(notes.at(-1)!, /burned in the lava: there is nothing to go back for/);
  // Standing on rock beside the pool, the same death leaves the items there to fetch.
  const bot2 = fakeBot();
  const tracker2 = new DeathTracker(bot2, { turn: () => 1, record: () => {}, note: () => {}, log: () => {} });
  (bot2 as unknown as { blockAt: (p: Vec3) => unknown }).blockAt = (p: Vec3) =>
    p.y < 33 ? { name: 'netherrack', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' };
  bot2.bag = [{ name: 'iron_sword', count: 1 }];
  await die(bot2, tracker2, new Vec3(-762470.5, 33, -587544.5));
  assert.equal(deathSpot(bot2)?.lostForGood, undefined);
});

test('deaths: killed in a Nether place marked dangerous, back in the Overworld: the items are kept for when it is geared (recording 80)', async () => {
  const { markDanger } = await import('../../src/bot/danger.js');
  const bot = fakeBot();
  const notes: string[] = [];
  const tracker = new DeathTracker(bot, { turn: () => 1, record: () => {}, note: (t) => notes.push(t), log: () => {} });
  bot.game = { dimension: 'the_nether', minY: 0 } as never;
  // The flee reflex marked the fortress corner it ran from, seconds before the wither skeleton's last hit.
  markDanger(bot, new Vec3(85, 53, -405), 'swarmed by a wither skeleton, a magma cube and a blaze');
  bot.bag = [{ name: 'diamond_pickaxe', count: 1 }, { name: 'iron_chestplate', count: 1 }, { name: 'netherrack', count: 58 }];
  bot.on('death', () => (bot as unknown as { _client: EventEmitter })._client.emit('death_combat_event', { playerId: 1, message: 'Bot was slain by Wither Skeleton' }));
  (bot.entity as unknown as { position: Vec3 }).position = new Vec3(83.5, 53, -410.5);
  tracker.sample();
  tracker.sample();
  bot.emit('death');
  // Back to life in the Overworld, with nothing.
  bot.bag = [];
  bot.game = { dimension: 'overworld', minY: -64 } as never;
  (bot.entity as unknown as { position: Vec3 }).position = new Vec3(-262, 72, 348);
  bot.emit('spawn');
  await new Promise((r) => setTimeout(r, 1600));
  const spot = deathSpot(bot);
  assert.equal(spot?.dimension, 'the_nether');
  assert.match(spot?.danger ?? '', /wither skeleton/i);
  assert.match(notes.at(-1)!, /dangerous place \([^)]*\), in the Nether: the items there do not age while you are away\. Leave them until you have a sword and two pieces of armour again/);
  // The same death in the Overworld (a place there marked dangerous), 140 blocks from where it comes
  // back to life, where the items go on ageing: left, as before.
  const bot2 = fakeBot();
  const tracker2 = new DeathTracker(bot2, { turn: () => 1, record: () => {}, note: () => {}, log: () => {} });
  markDanger(bot2, new Vec3(100, 40, 100), 'swarmed by 3 skeletons');
  bot2.bag = [{ name: 'diamond_pickaxe', count: 1 }];
  bot2.on('death', () => (bot2 as unknown as { _client: EventEmitter })._client.emit('death_combat_event', { playerId: 1, message: 'Bot was shot by Skeleton' }));
  await die(bot2, tracker2, new Vec3(102, 40, 101));
  assert.equal(deathSpot(bot2), undefined);
});

test('deaths: killed at a dangerous Overworld place, back to life out of the items\' tick range: kept for when it is geared (recording 85)', async () => {
  const { markDanger } = await import('../../src/bot/danger.js');
  const bot = fakeBot();
  const notes: string[] = [];
  const tracker = new DeathTracker(bot, { turn: () => 1, record: () => {}, note: (t) => notes.push(t), log: () => {} });
  // Recording 85: slain by zombies from a spawner by its portal, back to life 666 blocks off.
  markDanger(bot, new Vec3(-463, -36, 916), 'zombies from a spawner');
  bot.bag = [{ name: 'iron_sword', count: 1 }, { name: 'iron_chestplate', count: 1 }, { name: 'bow', count: 1 }, { name: 'cobblestone', count: 56 }];
  bot.on('death', () => (bot as unknown as { _client: EventEmitter })._client.emit('death_combat_event', { playerId: 1, message: 'Bot was slain by Zombie' }));
  (bot.entity as unknown as { position: Vec3 }).position = new Vec3(-462.5, -36, 916.5);
  tracker.sample();
  tracker.sample();
  bot.emit('death');
  bot.bag = [];
  (bot.entity as unknown as { position: Vec3 }).position = new Vec3(-234, 92, 291);
  bot.emit('spawn');
  await new Promise((r) => setTimeout(r, 1600));
  const spot = deathSpot(bot);
  assert.equal(spot?.dimension, 'overworld');
  assert.match(spot?.danger ?? '', /zombie/i);
  assert.match(notes.at(-1)!, /dangerous place \([^)]*\), 6\d\d blocks from where you came back to life: the items there do not age while you are more than about 160 blocks from them\. Leave them until you have a sword and two pieces of armour again, then go back for them/);
});

test('deaths: slain by zombies inside a spawner\'s keep-away ground, back to life far off: kept for later, no warden in the note (recording 85)', async () => {
  const { markAvoid, markDanger, noGearHelps, dangerAt } = await import('../../src/bot/danger.js');
  const bot = fakeBot();
  const notes: string[] = [];
  const tracker = new DeathTracker(bot, { turn: () => 1, record: () => {}, note: (t) => notes.push(t), log: () => {} });
  // leaveSpawner marked the zombie spawner by its portal 5 minutes before (as spawners.ts does).
  const zone = markAvoid(bot, new Vec3(-470, -40, 920), 'a zombie spawner, its mobs swarm whoever comes near', 24);
  zone.spawner = true;
  bot.bag = [{ name: 'iron_sword', count: 1 }, { name: 'iron_chestplate', count: 1 }, { name: 'golden_helmet', count: 1 }, { name: 'shield', count: 1 }];
  bot.on('death', () => (bot as unknown as { _client: EventEmitter })._client.emit('death_combat_event', { playerId: 1, message: 'Bot was slain by Zombie' }));
  (bot.entity as unknown as { position: Vec3 }).position = new Vec3(-462.5, -36, 916.5);
  tracker.sample();
  tracker.sample();
  bot.emit('death');
  bot.bag = [];
  (bot.entity as unknown as { position: Vec3 }).position = new Vec3(-284, 123, 309);
  bot.emit('spawn');
  await new Promise((r) => setTimeout(r, 1600));
  // The zone keeps its own reason, and is still not one gear cannot help with.
  assert.match(dangerAt(bot, new Vec3(-463, -36, 916))!.why, /zombie spawner/);
  assert.equal(noGearHelps(dangerAt(bot, new Vec3(-463, -36, 916))), false);
  assert.match(deathSpot(bot)?.danger ?? '', /zombie spawner/);
  assert.doesNotMatch(notes.at(-1)!, /warden/i);
  assert.match(notes.at(-1)!, /dangerous place \(a zombie spawner[^)]*\), 65\d blocks from where you came back to life[^]*Leave them until you have a sword and two pieces of armour again, then go back for them/);
  // A warden's ground stays one no gear helps with, and a mob marked there does not rename it.
  const w = markAvoid(bot, new Vec3(0, -50, 0), 'a warden (the deep dark)');
  markDanger(bot, new Vec3(2, -50, 1), 'swarmed by 2 zombies');
  assert.equal(w.why, 'a warden (the deep dark)');
  assert.equal(noGearHelps(w), true);
});

test('deaths: died among four zombies, back to life 80 blocks off: the spot is marked, the items left until geared (side run 17)', async () => {
  const { dangerAt } = await import('../../src/bot/danger.js');
  const { crowdAt } = await import('../../src/reflex/deaths.js');
  const bot = fakeBot();
  const notes: string[] = [];
  const tracker = new DeathTracker(bot, { turn: () => 1, record: () => {}, note: (t) => notes.push(t), log: () => {} });
  const at = new Vec3(-5199995.5, -54, -1700430.5);
  const mob = (id: number, name: string, dx: number, dz: number) => ({ id, name, type: 'hostile', position: at.offset(dx, 0, dz), metadata: [] });
  // Two zombies: no crowd.
  Object.assign(bot, { entities: { 1: bot.entity, 2: mob(2, 'zombie', 0.5, 0), 3: mob(3, 'zombie', -1, 1) } });
  assert.equal(crowdAt(bot, at), undefined);
  // Four, and a cow: "4 zombies". A wither skeleton counts two.
  Object.assign(bot, { entities: { 1: bot.entity, 2: mob(2, 'zombie', 0.5, 0), 3: mob(3, 'zombie', -1, 1), 4: mob(4, 'zombie', 2, -1), 5: mob(5, 'zombie', 0, 2.5), 6: { id: 6, name: 'cow', type: 'animal', position: at.offset(1, 0, 0), metadata: [] } } });
  assert.equal(crowdAt(bot, at), '4 zombies');
  assert.equal(crowdAt(bot, at.offset(20, 0, 0)), undefined);
  bot.bag = [{ name: 'iron_sword', count: 1 }, { name: 'iron_chestplate', count: 1 }, { name: 'diamond_pickaxe', count: 1 }, { name: 'cobbled_deepslate', count: 64 }];
  bot.on('death', () => (bot as unknown as { _client: EventEmitter })._client.emit('death_combat_event', { playerId: 1, message: 'Bot was slain by Zombie' }));
  (bot.entity as unknown as { position: Vec3 }).position = at;
  tracker.sample();
  tracker.sample();
  bot.emit('death');
  // Back to life in its bed, 78 blocks off, with nothing on.
  bot.bag = [];
  Object.assign(bot, { entities: { 1: bot.entity } });
  (bot.entity as unknown as { position: Vec3 }).position = new Vec3(-5199977.5, -53, -1700507.5);
  bot.emit('spawn');
  await new Promise((r) => setTimeout(r, 1600));
  assert.match(dangerAt(bot, at)?.why ?? '', /died among 4 zombies/);
  assert.equal(deathSpot(bot), undefined);
  assert.match(notes.at(-1)!, /dangerous place/);
});
