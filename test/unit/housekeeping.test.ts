import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { armourUpgrades, junk } from '../../src/bot/housekeeping.js';
import { saplingFor } from '../../src/skills/base.js';

/** A bot with these inventory stacks, wearing `worn` (armour slot number → item name). */
function botWith(stacks: Array<[string, number]>, worn: Record<number, string> = {}): Bot {
  const items = stacks.map(([name, count], i) => ({ name, count, type: 1000 + i }));
  const slots: Array<{ name: string } | null> = new Array(46).fill(null);
  for (const [slot, name] of Object.entries(worn)) slots[Number(slot)] = { name };
  return { inventory: { items: () => items, slots } } as unknown as Bot;
}

test('armour: a better piece in the bag is an upgrade, a worse one is not', () => {
  const bot = botWith(
    [
      ['iron_helmet', 1],
      ['iron_chestplate', 1],
      ['leather_boots', 1],
    ],
    { 5: 'leather_helmet', 6: 'diamond_chestplate' },
  );
  const ups = armourUpgrades(bot).map((u) => `${u.item.name}->${u.dest}`);
  assert.deepEqual(ups.sort(), ['iron_helmet->head', 'leather_boots->feet']);
});

test('junk: keeps useful amounts and drops the rest, never valuables', () => {
  const bot = botWith([
    ['dirt', 40],
    ['andesite', 5],
    ['poisonous_potato', 3],
    ['oak_sapling', 10],
    ['diamond', 20],
    ['cobblestone', 64],
  ]);
  const out = Object.fromEntries(junk(bot).map((j) => [j.name, j.count]));
  assert.deepEqual(out, { dirt: 8, andesite: 5, poisonous_potato: 3, oak_sapling: 6 });
});

test('saplings: each log names the sapling that grows it', () => {
  assert.equal(saplingFor('oak_log'), 'oak_sapling');
  assert.equal(saplingFor('dark_oak_log'), 'dark_oak_sapling');
  assert.equal(saplingFor('mangrove_log'), 'mangrove_propagule');
  assert.equal(saplingFor('stripped_oak_log'), undefined);
  assert.equal(saplingFor('crimson_stem'), undefined);
});
