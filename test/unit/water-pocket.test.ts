import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demoScript } from '../../src/llm/scripted.js';

const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' as const });
// The ore bench's first iron spot (17 December), on a frozen sea: the stairs down went through the ice
// into packed ice with the sea on every side.
const WATER =
  'SkillError: No safe way down from (695, 53, 1152) (south: water next to (695, 54, 1153); west: water next to (694, 53, 1152); ' +
  'east: water next to (696, 54, 1152); north: water next to (695, 54, 1151)). Move a few blocks away and try again.';
const CAVE =
  'SkillError: No safe way down from (100, 40, 100) (south: a drop of 9 below (100, 39, 101); west: water next to (99, 40, 100); ' +
  'east: lava next to (101, 39, 100); north: a drop of 12 below (100, 39, 99)). Move a few blocks away and try again.';
const prompt = (failure: string, recent: string[] = []) =>
  `[milestone:iron_pickaxe]\nPosition: x=695.5 y=53 z=1152.6 (overworld, standing on packed_ice, under rock)\n` +
  'Equipped: hand=stone_pickaxe\nHealth: 20/20  Food: 20/20  Saturation: 5\n' +
  'Inventory (25 empty slots): stone_pickaxe x1, stone_sword x1, crafting_table x1, furnace x1, oak_planks x8, stick x4, torch x8, cooked_beef x4\n\n' +
  `# Recent actions (oldest first)\n${recent.join('\n')}\nLAST ACTION FAILED: ${failure}\n\n# Your learned skills\nNone yet.`;
const plan = (p: string) => JSON.parse(demoScript(req(p), 8)) as { subgoal: string; code: string };

test('no way down with water on every side: climb out and dig down somewhere else (ore bench, iron spot 1)', () => {
  // Before: a 6-block tunnel "on to solid rock", which went 0 blocks into the sea, then the same dig
  // down again, for all 12 turns of the run.
  const r = plan(prompt(WATER));
  assert.equal(r.subgoal, 'move on');
  assert.match(r.code, /explore\('random', 48\)/);
  // Some other way blocked than water (a cave, lava): tunnel on a few blocks, as before.
  assert.match(plan(prompt(CAVE)).code, /tunnel\('ahead', 6\)/);
  // A tunnel on that got nowhere a turn or two ago: away from here altogether.
  const stuck = 'Turn 3 [move on] OK in 0.0s → Tunnelled 0 blocks south to (100, 40, 100) (stopped: water next to (100, 41, 101)) | no change';
  assert.match(plan(prompt(CAVE, [stuck])).code, /explore\('random', 48\)/);
});

test('water on every side counts "water at" and "water below" sides too (side run 16, y 55)', () => {
  // Side run 16 (17 December, 06:30): one side's cell was water itself and one had water below; the
  // tunnel on went 0 blocks, and 700 turns of dig down, tunnel on and iron went by in 15 minutes.
  const side16 =
    'SkillError: No safe way down from (-4099778, 56, 5299853) (south: water next to (-4099778, 57, 5299854); west: water at (-4099779, 55, 5299853); ' +
    'east: water next to (-4099777, 55, 5299853); north: water next to (-4099778, 55, 5299852)). Move a few blocks away and try again.';
  assert.match(plan(prompt(side16)).code, /explore\('random', 48\)/);
  const below =
    'SkillError: No safe way down from (-4099784, 55, 5299850) (east: water next to (-4099783, 55, 5299850); south: water at (-4099784, 56, 5299851); ' +
    'north: water next to (-4099784, 55, 5299849); west: water below). Move a few blocks away and try again.';
  assert.match(plan(prompt(below)).code, /explore\('random', 48\)/);
  // Three sides water and one a drop: tunnel on a few blocks, as before.
  const three =
    'SkillError: No safe way down from (1, 55, 1) (south: water next to (1, 56, 2); west: water at (0, 55, 1); ' +
    'east: water next to (2, 55, 1); north: a deep drop). Move a few blocks away and try again.';
  assert.match(plan(prompt(three)).code, /tunnel\('ahead', 6\)/);
});

test('no dry ground but by a way down found flooded: further off (ore bench, iron spot 1)', () => {
  // digDown keeps away from where a way down was flooded; with nothing else near, it says so.
  const r = plan(prompt('SkillError: No dry ground within 48 blocks but by the flooded way down at x 695, z 1152; explore() away from the water first'));
  assert.equal(r.subgoal, 'move on');
  assert.match(r.code, /explore\('random', 48\)/);
});
