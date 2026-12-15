import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { angryEndermen, pourCell, waterForEndermen } from '../../src/reflex/behaviours.js';

const KEYS = ['shared_flags', 'air_supply', 'custom_name', 'custom_name_visible', 'silent', 'no_gravity', 'pose', 'ticks_frozen', 'health', 'mob_flags', 'carry_state', 'creepy', 'stared_at'];
const CREEPY = KEYS.indexOf('creepy');

function enderman(id: number, x: number, z: number, angry: boolean) {
  const metadata: unknown[] = [];
  metadata[CREEPY] = angry;
  return { id, name: 'enderman', position: new Vec3(x, 64, z), metadata, isValid: true };
}

function fakeBot(o: { blocks?: (p: Vec3) => { name: string; boundingBox: string } | null; dimension?: string; entities?: Record<number, unknown> }): Bot {
  return {
    entity: { position: new Vec3(0.5, 64, 0.5) },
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
