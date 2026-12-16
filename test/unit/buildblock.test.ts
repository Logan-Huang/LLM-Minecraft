import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Bot } from 'mineflayer';
import { buildBlock, buildBlockCount, TOOL_STONE_KEPT } from '../../src/skills/progression.js';

/** A bot in `dimension` carrying the given stacks, in this slot order. */
function bag(dimension: string, stacks: Array<[string, number]>) {
  const items = stacks.map(([name, count], slot) => ({ name, count, slot, type: slot }));
  return { inventory: { items: () => items }, game: { dimension } } as unknown as Bot;
}

test('buildBlock: other blocks before the stone for pickaxes, and some of that kept in the Nether (side run 6)', () => {
  // Side run 6's bag, cobbled deepslate in a slot before the netherrack: the netherrack goes first.
  const side6 = bag('the_nether', [['cobbled_deepslate', 55], ['cobblestone', 18], ['netherrack', 15], ['tuff', 10]]);
  assert.equal(buildBlock(side6)?.name, 'netherrack');
  assert.equal(buildBlockCount(side6), 15 + 10 + 55 + 18 - TOOL_STONE_KEPT);
  // Only stone left: built with down to the 15 kept for five pickaxes, then not (but `any` for a
  // reflex out of danger).
  assert.equal(TOOL_STONE_KEPT, 15);
  assert.equal(buildBlock(bag('the_nether', [['cobblestone', 4], ['cobbled_deepslate', 12]]))?.name, 'cobbled_deepslate');
  const kept = bag('the_nether', [['cobblestone', 6], ['cobbled_deepslate', 9]]);
  assert.equal(buildBlock(kept), undefined);
  assert.equal(buildBlockCount(kept), 0);
  assert.ok(buildBlock(kept, true));
  // Out of the Nether, where stone is everywhere, all of it.
  const home = bag('overworld', [['cobblestone', 3]]);
  assert.equal(buildBlock(home)?.name, 'cobblestone');
  assert.equal(buildBlockCount(home), 3);
  assert.equal(buildBlock(bag('the_nether', [['gravel', 13], ['soul_sand', 8]])), undefined);
});
