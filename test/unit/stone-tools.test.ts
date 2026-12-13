import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoScript, stoneCarried } from '../../src/llm/scripted.js';
import type { LLMRequest } from '../../src/llm/types.js';

const req = (prompt: string): LLMRequest => ({ system: '', prompt, purpose: 'plan' });
const plan = (p: string) => JSON.parse(demoScript(req(p), 0)) as { subgoal: string; code: string };

function prompt(milestone: string, inventory: string): string {
  return [
    `[milestone:${milestone}]`,
    '# Observation',
    'Position: x=3599889.5 y=12 z=1800530.5 (overworld, standing on deepslate)',
    'Health: 20/20  Food: 20/20  Saturation: 5',
    'Time: day (2000/24000)',
    'Equipped: hand=none',
    `Inventory (20 empty slots): ${inventory}`,
    '',
    'LAST ACTION FAILED: ActionTimeoutError: Action timed out after 60s and was stopped. Split the work into smaller steps.',
    '',
  ].join('\n');
}

test('stoneCarried counts cobblestone and cobbled deepslate', () => {
  assert.equal(stoneCarried('cobblestone x60, cobbled_deepslate x6, dirt x3'), 66);
  assert.equal(stoneCarried('dirt x3, stone_pickaxe x1'), 0);
});

test('a stone tool with the stone in the bag: craft it, not explore (side run 2, pickaxe broken at y 12)', () => {
  assert.equal(plan(prompt('stone_pickaxe', 'cobblestone x60, oak_log x1, oak_planks x1, crafting_table x1')).subgoal, 'craft stone pickaxe');
  assert.equal(plan(prompt('stone_sword', 'cobbled_deepslate x4, oak_planks x2, crafting_table x1, stone_pickaxe x1')).subgoal, 'craft stone sword');
  assert.equal(plan(prompt('furnace', 'cobblestone x9, crafting_table x1, stone_pickaxe x1')).subgoal, 'craft furnace');
});

test('a stone tool with no stone and a failure that says so: explore, as before', () => {
  assert.equal(plan(prompt('stone_pickaxe', 'oak_planks x1, crafting_table x1, wooden_pickaxe x1')).subgoal, 'find stone');
  assert.equal(plan(prompt('furnace', 'cobblestone x5, crafting_table x1, stone_pickaxe x1')).subgoal, 'find stone');
});
