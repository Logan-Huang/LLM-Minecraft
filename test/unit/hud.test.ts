import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { armorPoints, hudState, Textures } from '../../src/viewer/hud.js';

const tex = Textures.find('1.21.4');

test('armour points are counted as the game counts them', () => {
  assert.equal(armorPoints('iron_chestplate'), 6);
  assert.equal(armorPoints('golden_boots'), 1);
  assert.equal(armorPoints('diamond_helmet'), 3);
  assert.equal(armorPoints('turtle_helmet'), 2);
  assert.equal(armorPoints('elytra'), 0);
  assert.equal(armorPoints(undefined), 0);
});

test('the viewer textures are found', () => {
  assert.ok(tex, 'prismarine-viewer textures for 1.21.4');
});

test('tools and food are flat pictures, blocks are cubes, slabs half cubes', () => {
  assert.deepEqual(tex!.icon('iron_pickaxe'), { kind: 'flat', tex: 'items/iron_pickaxe' });
  const table = tex!.icon('crafting_table');
  assert.equal(table.kind, 'cube');
  if (table.kind === 'cube') {
    assert.match(table.top, /crafting_table_top/);
    assert.match(table.left, /crafting_table_front/);
  }
  const slab = tex!.icon('oak_slab');
  assert.equal(slab.kind, 'cube');
  if (slab.kind === 'cube') assert.equal(slab.half, true);
  assert.equal(tex!.icon('shield').kind, 'shield');
  const grass = tex!.icon('grass_block');
  assert.equal(grass.kind, 'cube');
  if (grass.kind === 'cube') assert.ok(grass.tint?.[0], 'grass top is tinted');
});

test("a fallback picture is used only when it shares a word with the item's name", () => {
  // The chest model has no plain textures; the fallback must not hand it planks.
  assert.equal(tex!.icon('chest').kind, 'none');
  const skull = tex!.icon('wither_skeleton_skull');
  assert.ok(!(skull.kind === 'cube' && /soul_sand/.test(skull.top)), 'no soul sand for a skull');
});

test('the HUD state reads slots, wear, armour, air and experience from the bot', () => {
  const slots: unknown[] = [];
  slots[5] = { name: 'iron_helmet', count: 1, maxDurability: 165, durabilityUsed: 0 };
  slots[6] = { name: 'iron_chestplate', count: 1, maxDurability: 240, durabilityUsed: 60 };
  slots[8] = { name: 'golden_boots', count: 1, maxDurability: 91, durabilityUsed: 0 };
  slots[36] = { name: 'iron_pickaxe', count: 1, maxDurability: 250, durabilityUsed: 125 };
  slots[37] = { name: 'cobblestone', count: 40 };
  slots[45] = { name: 'shield', count: 1, maxDurability: 336, durabilityUsed: 0 };
  const bot = {
    inventory: { slots },
    quickBarSlot: 0,
    health: 15.5,
    food: 17,
    oxygenLevel: 9,
    experience: { level: 7, progress: 0.25 },
  } as unknown as Bot;
  const s = hudState(bot, tex);
  assert.equal(s.slots.length, 46);
  assert.equal(s.slots[7], null);
  assert.deepEqual(s.slots[37], { n: 'cobblestone', c: 40 });
  assert.equal(s.slots[5]!.d, undefined, 'an unworn piece shows no wear bar');
  assert.equal(s.slots[6]!.d, 0.75);
  assert.equal(s.slots[36]!.d, 0.5);
  assert.equal(s.armor, 2 + 6 + 1);
  assert.equal(s.air, 9);
  assert.equal(s.level, 7);
  assert.equal(s.xp, 0.25);
  assert.equal(s.icons.iron_pickaxe.kind, 'flat');
  assert.equal(s.icons.cobblestone.kind, 'cube');
  assert.equal(s.icons.shield.kind, 'shield');
});

test('without textures every item gets a label, and air defaults to full', () => {
  const slots: unknown[] = [];
  slots[36] = { name: 'netherite_sword', count: 1 };
  const bot = { inventory: { slots }, health: 20, food: 20 } as unknown as Bot;
  const s = hudState(bot, undefined);
  assert.deepEqual(s.icons.netherite_sword, { kind: 'none', label: 'nether' });
  assert.equal(s.air, 20);
  assert.equal(s.sel, 0);
  assert.equal(s.armor, 0);
});
