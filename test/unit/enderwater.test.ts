import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { angryEndermen, outOfWaterCell, pourCell, pourSpot, waterForEndermen, waterSpreadsRound } from '../../src/reflex/behaviours.js';
import { inPerchReach } from '../../src/bot/dragon.js';

const KEYS = ['shared_flags', 'air_supply', 'custom_name', 'custom_name_visible', 'silent', 'no_gravity', 'pose', 'ticks_frozen', 'health', 'mob_flags', 'carry_state', 'creepy', 'stared_at'];
const CREEPY = KEYS.indexOf('creepy');

function enderman(id: number, x: number, z: number, angry: boolean) {
  const metadata: unknown[] = [];
  metadata[CREEPY] = angry;
  return { id, name: 'enderman', position: new Vec3(x, 64, z), metadata, isValid: true };
}

function fakeBot(o: { blocks?: (p: Vec3) => { name: string; boundingBox: string } | null; dimension?: string; entities?: Record<number, unknown>; at?: Vec3 }): Bot {
  return {
    entity: { position: o.at ?? new Vec3(0.5, 64, 0.5) },
    game: { dimension: o.dimension ?? 'the_end' },
    registry: { entitiesByName: { enderman: { metadataKeys: KEYS } } },
    entities: o.entities ?? {},
    blockAt: (p: Vec3) => (o.blocks ? o.blocks(p) : p.y < 64 ? { name: 'end_stone', boundingBox: 'block' } : { name: 'air', boundingBox: 'empty' }),
  } as unknown as Bot;
}

test('waterForEndermen: one within 6 at 14 health or less, or a second within 12; not one at full health, nor one far off', () => {
  assert.equal(waterForEndermen(20, 2, 1), false); // one at full health: fought
  assert.equal(waterForEndermen(14, 2, 1), true);
  assert.equal(waterForEndermen(20, 2, 2), true); // dragon1: two upon a bot at 17.8
  assert.equal(waterForEndermen(8, 7, 3), false); // none within 6 yet (the nook's, while one is on its way)
  assert.equal(waterForEndermen(10, 6, 1), true);
});

test('angryEndermen: only angry ones, within range, nearest first', () => {
  const bot = fakeBot({ entities: { 1: enderman(1, 5.5, 0.5, true), 2: enderman(2, 2.5, 0.5, true), 3: enderman(3, 1.5, 0.5, false), 4: enderman(4, 20.5, 0.5, true) } });
  assert.deepEqual(angryEndermen(bot, 12).map((e) => e.id), [2, 1]);
  assert.deepEqual(angryEndermen(bot, 3).map((e) => e.id), [2]);
});

test('pourCell: air over end stone; not in the Nether, not over water or into a block or a slab', () => {
  assert.deepEqual(pourCell(fakeBot({})), new Vec3(0, 64, 0));
  assert.equal(pourCell(fakeBot({ dimension: 'the_nether' })), undefined);
  assert.equal(pourCell(fakeBot({ blocks: (p) => (p.y < 64 ? { name: 'water', boundingBox: 'empty' } : { name: 'air', boundingBox: 'empty' }) })), undefined);
  assert.equal(pourCell(fakeBot({ blocks: (p) => (p.y < 64 ? { name: 'end_stone', boundingBox: 'block' } : { name: 'oak_slab', boundingBox: 'block' }) })), undefined);
  // Short grass washes away: water goes in its cell.
  assert.deepEqual(pourCell(fakeBot({ dimension: 'overworld', blocks: (p) => (p.y < 64 ? { name: 'grass_block', boundingBox: 'block' } : { name: 'short_grass', boundingBox: 'empty' }) })), new Vec3(0, 64, 0));
});

// Level end stone at feet 64, with a step down one block for z >= `drop` (a slope, as on the island).
const AIR = { name: 'air', boundingBox: 'empty' };
const STONE = { name: 'end_stone', boundingBox: 'block' };
const stepAt = (drop: number) => (p: Vec3) => (p.y < (p.z >= drop ? 63 : 64) ? STONE : AIR);

test('waterSpreadsRound: level open ground; not with a way down within 5 blocks, nor beside a one-high step', () => {
  const at = new Vec3(0, 64, 0);
  assert.equal(waterSpreadsRound(fakeBot({}), at), true);
  // The step 2 blocks off: the water runs only that way (a bench bot was carried down it).
  assert.equal(waterSpreadsRound(fakeBot({ blocks: stepAt(2) }), at), false);
  assert.equal(waterSpreadsRound(fakeBot({ blocks: stepAt(4) }), at), false);
  // 5 off: the cell beside it on that side looks 4 on and finds it (a check bot was carried off so).
  assert.equal(waterSpreadsRound(fakeBot({ blocks: stepAt(5) }), at), false);
  // 6 blocks off: out of the water's reach.
  assert.equal(waterSpreadsRound(fakeBot({ blocks: stepAt(6) }), at), true);
  // A one-high step up beside it: an enderman on it reaches the bot. Two high: no.
  const wall = (h: number) => (p: Vec3) => (p.y < 64 || (p.x === 1 && p.y < 64 + h) ? STONE : AIR);
  assert.equal(waterSpreadsRound(fakeBot({ blocks: wall(1) }), at), false);
  assert.equal(waterSpreadsRound(fakeBot({ blocks: wall(2) }), at), true);
  // A one-high step two cells off (or at a corner): an enderman on its edge reaches over the water.
  const stepUp = (x: number, z: number) => (p: Vec3) => (p.y < 64 || (p.x >= x && p.z >= z && p.y < 65) ? STONE : AIR);
  assert.equal(waterSpreadsRound(fakeBot({ blocks: stepUp(2, -99) }), at), false);
  assert.equal(waterSpreadsRound(fakeBot({ blocks: stepUp(1, 1) }), at), false);
  assert.equal(waterSpreadsRound(fakeBot({ blocks: stepUp(2, 2) }), at), false);
  // Three cells off: out of its reach.
  assert.equal(waterSpreadsRound(fakeBot({ blocks: stepUp(3, -99) }), at), true);
});

test('pourSpot: its own cell on level ground; else the nearest level cell within 5, away from the step', () => {
  assert.deepEqual(pourSpot(fakeBot({})), new Vec3(0, 64, 0));
  const spot = pourSpot(fakeBot({ blocks: stepAt(2) }));
  assert.ok(spot, 'a spot');
  assert.ok(waterSpreadsRound(fakeBot({ blocks: stepAt(2) }), spot!));
  assert.ok(spot!.distanceTo(new Vec3(0, 64, 0)) <= 5);
  // Nothing level within 5 (a step every 2 blocks): none.
  const steps = (p: Vec3) => (p.y < 64 - Math.floor(p.z / 2) ? STONE : AIR);
  assert.equal(pourSpot(fakeBot({ blocks: steps })), undefined);
});

test('outOfWaterCell: off it across or below it is out; up in the air over it (a hit\'s knock-up) is not', () => {
  const cell = new Vec3(6, 64, 10);
  assert.equal(outOfWaterCell(cell, new Vec3(6.5, 64, 10.5), false), false); // in it
  assert.equal(outOfWaterCell(cell, new Vec3(6.52, 65.24, 10.5), true), false); // dragon-j: knocked up 1.2 by a hit
  assert.equal(outOfWaterCell(cell, new Vec3(6.52, 65.24, 10.5), false), true); // stood on something above it
  assert.equal(outOfWaterCell(cell, new Vec3(8.2, 64, 10.5), false), true); // 1.7 off across
  assert.equal(outOfWaterCell(cell, new Vec3(8.2, 65, 10.5), true), true); // knocked off across, in the air
  assert.equal(outOfWaterCell(cell, new Vec3(6.5, 62.5, 10.5), true), true); // fell below it
  assert.equal(outOfWaterCell(cell, new Vec3(7.4, 64, 11.2), false), false); // 1.1 off: walks back in
});

test('pourSpot: with the dragon alive, never a cell its head could reach from the fountain', () => {
  // The fountain's pillar at x 0, z 0 up to 67, level end stone round it (feet at 64).
  const island = (p: Vec3) => (p.x === 0 && p.z === 0 && p.y <= 67 ? { name: 'bedrock', boundingBox: 'block' } : p.y < 64 ? STONE : AIR);
  const at = new Vec3(5.5, 64, 0.5);
  // No dragon (killed): its own cell, 5 blocks from the fountain.
  assert.deepEqual(pourSpot(fakeBot({ blocks: island, at })), new Vec3(5, 64, 0));
  // The dragon alive (out circling): not there, nor anywhere in the ring its head sweeps (beside the
  // pillar, right under where its middle sits, is out of it).
  const dragon = { id: 9, name: 'ender_dragon', position: new Vec3(40, 80, 40), metadata: [] };
  const clear = (p: Vec3) => !inPerchReach(p.offset(0.5, 0, 0.5), 67);
  assert.equal(clear(new Vec3(5, 64, 0)), false);
  const spot = pourSpot(fakeBot({ blocks: island, at, entities: { 9: dragon } }));
  assert.ok(spot && clear(spot), `${spot} is out of the head's reach`);
  assert.ok(spot!.distanceTo(new Vec3(5, 64, 0)) <= 5);
  // A late chain's pour spot, 5.7 from the middle: not even as the bot's own cell.
  assert.equal(clear(new Vec3(-4, 64, -5)), false);
  const there = pourSpot(fakeBot({ blocks: island, at: new Vec3(-3.5, 64, -4.5), entities: { 9: dragon } }));
  assert.ok(!there || clear(there), `${there}`);
  // Out of the End no fountain: its own cell.
  assert.deepEqual(pourSpot(fakeBot({ blocks: island, at, entities: { 9: dragon }, dimension: 'overworld' })), new Vec3(5, 64, 0));
});
