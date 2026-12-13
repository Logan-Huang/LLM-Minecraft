import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { canDuelCreeper, creeperState, goodArmour } from '../../src/reflex/behaviours.js';
import type { Threat } from '../../src/reflex/senses.js';

const KEYS = ['shared_flags', 'air_supply', 'custom_name', 'custom_name_visible', 'silent', 'no_gravity', 'pose', 'ticks_frozen', 'living_entity_flags', 'health', 'effect_particles', 'effect_ambience', 'arrow_count', 'stinger_count', 'sleeping_pos', 'mob_flags', 'swell_dir', 'is_powered', 'is_ignited'];

/** A bot on stone ground wearing `worn` (slot → name), carrying `items`. */
function botWith(worn: Record<number, string>, items: string[]): Bot {
  const slots: Array<{ name: string } | null> = new Array(46).fill(null);
  for (const [slot, name] of Object.entries(worn)) slots[Number(slot)] = { name };
  return {
    registry: { entitiesByName: { creeper: { metadataKeys: KEYS } } },
    entity: { position: new Vec3(0.5, 64, 0.5) },
    inventory: { slots, items: () => items.map((name) => ({ name, count: 1 })) },
    blockAt: (p: Vec3) => ({ name: p.y < 64 ? 'stone' : 'air', boundingBox: p.y < 64 ? 'block' : 'empty', position: p }),
  } as unknown as Bot;
}

function creeper(meta: Record<number, unknown> = {}, dist = 6): Threat {
  const metadata: unknown[] = [];
  for (const [k, v] of Object.entries(meta)) metadata[Number(k)] = v;
  const entity = { id: 7, name: 'creeper', position: new Vec3(dist + 0.5, 64, 0.5), metadata } as unknown as Entity;
  return { entity, name: 'creeper', kind: 'explosive', dist, visible: true, attackedUs: false, engage: true } as Threat;
}

const IRON = { 5: 'iron_helmet', 6: 'iron_chestplate', 7: 'iron_leggings', 8: 'iron_boots' };

test('creeperState: hissing, lit or charged from its data', () => {
  const bot = botWith({}, []);
  assert.deepEqual(creeperState(bot, creeper().entity), { swelling: false, charged: false });
  assert.deepEqual(creeperState(bot, creeper({ 16: 1 }).entity), { swelling: true, charged: false });
  assert.deepEqual(creeperState(bot, creeper({ 16: -1, 18: true }).entity), { swelling: true, charged: false });
  assert.deepEqual(creeperState(bot, creeper({ 17: true }).entity), { swelling: false, charged: true });
});

test('canDuelCreeper: armed, in iron, healthy, and it is the only one after the bot', () => {
  const geared = botWith(IRON, ['iron_sword']);
  const t = creeper();
  assert.equal(goodArmour(geared), 4);
  assert.equal(canDuelCreeper(geared, t, [t], 20), true);
  assert.equal(canDuelCreeper(geared, t, [t], 14), false, 'hurt');
  assert.equal(canDuelCreeper(botWith({ 6: 'iron_chestplate' }, ['iron_sword']), t, [t], 20), false, 'one piece of iron');
  // A shield takes the whole blast when raised towards it: recording 45's bot, in one piece of iron
  // with a shield, ran from a creeper three times through a cave instead, into four more mobs.
  const shielded = botWith({ 6: 'iron_chestplate', 45: 'shield' }, ['iron_sword']);
  assert.equal(canDuelCreeper(shielded, t, [t], 20), true, 'a shield');
  assert.equal(canDuelCreeper(shielded, t, [t], 15), false, 'a shield, hurt');
  assert.equal(canDuelCreeper(botWith({ 45: 'shield' }, ['stone_sword']), t, [t], 16), true, 'a shield and no armour');
  assert.equal(canDuelCreeper(botWith(IRON, ['wooden_sword']), t, [t], 20), false, 'wooden sword');
  const other = { ...creeper({}, 9), entity: { ...t.entity, id: 8 } as Entity };
  assert.equal(canDuelCreeper(geared, t, [t, other], 20), false, 'two creepers');
  assert.equal(canDuelCreeper(geared, creeper({ 17: true }), [creeper({ 17: true })], 20), false, 'charged');
  const hissing = creeper({ 16: 1 }, 2.5);
  assert.equal(canDuelCreeper(geared, hissing, [hissing], 20), false, 'already hissing close by');
  // Once the duel is on, its own backing off handles the hissing, down to 12 health.
  assert.equal(canDuelCreeper(geared, hissing, [hissing], 13, true), true);
});

test('canDuelCreeper: with no armour, only one that has followed the bot through three runs, at full health', () => {
  const bare = botWith({}, ['stone_sword']);
  const t = creeper();
  assert.equal(canDuelCreeper(bare, t, [t], 20), false, 'not stalked');
  assert.equal(canDuelCreeper(bare, t, [t], 20, false, true), true);
  assert.equal(canDuelCreeper(bare, t, [t], 17, false, true), false, 'not at full health');
  assert.equal(canDuelCreeper(bare, t, [t], 13, true, true), true, 'once the duel is on');
  assert.equal(canDuelCreeper(botWith({}, ['wooden_sword']), t, [t], 20, false, true), false, 'wooden sword');
  assert.equal(canDuelCreeper(bare, creeper({ 17: true }), [creeper({ 17: true })], 20, false, true), false, 'charged');
  const hissing = creeper({ 16: 1 }, 2.5);
  assert.equal(canDuelCreeper(bare, hissing, [hissing], 20, false, true), false, 'already hissing close by');
});
