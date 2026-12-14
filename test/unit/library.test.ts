import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runSandboxed } from '../../src/sandbox/runner.js';
import { SkillLibrary, parseSkillFile, tokens } from '../../src/skills/library.js';
import { parseAction } from '../../src/agent/parse.js';
import { buildTurnPrompt } from '../../src/agent/prompts.js';
import { demoScript, SCRIPT_SKILLS } from '../../src/llm/scripted.js';
import type { LLMRequest } from '../../src/llm/types.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skills-test-'));
const def = (name: string, code: string, extra: Record<string, unknown> = {}) => ({
  name,
  params: '',
  description: `does ${name}`,
  code,
  ...extra,
});

// --- sandbox ---------------------------------------------------------------------------------

test('learned skills are callable from the action, can call each other, and report each call', async () => {
  const results: Array<[string, boolean, string | undefined]> = [];
  const r = await runSandboxed({
    code: `const a = await addOne(1);\nconst b = await addTwo(a);\nreturn b;`,
    timeoutMs: 2000,
    globals: () => ({}),
    learned: {
      skills: [
        { name: 'addOne', params: 'n', body: 'await sleep(1);\nreturn n + 1;' },
        { name: 'addTwo', params: 'n = 0', body: 'return await addOne(await addOne(n));' },
      ],
      onResult: (name, ok, err) => results.push([name, ok, err]),
    },
  });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.returnValue, '4');
  assert.deepEqual(results.map(([n, ok]) => `${n}:${ok}`), ['addOne:true', 'addOne:true', 'addOne:true', 'addTwo:true']);
});

test("a learned skill's error carries its own file name and line, and is reported as a failure", async () => {
  const results: Array<[string, boolean, string | undefined]> = [];
  const r = await runSandboxed({
    code: `return await breaks();`,
    timeoutMs: 2000,
    globals: () => ({}),
    learned: { skills: [{ name: 'breaks', params: '', body: 'const x = 1;\nthrow new Error("no furnace");' }], onResult: (n, ok, e) => results.push([n, ok, e]) },
  });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Error: no furnace');
  assert.match(r.stack ?? '', /skill-breaks\.js:2/);
  assert.deepEqual(results, [['breaks', false, 'Error: no furnace']]);
});

test('a skill call cut short by an interrupt is not counted against the skill', async () => {
  const results: unknown[] = [];
  const ac = new AbortController();
  setTimeout(() => ac.abort('a zombie'), 50);
  const r = await runSandboxed({
    code: `return await slow();`,
    timeoutMs: 2000,
    interrupt: ac.signal,
    globals: () => ({}),
    learned: { skills: [{ name: 'slow', params: '', body: 'await sleep(1000);' }], onResult: (...a) => results.push(a) },
  });
  assert.equal(r.interrupted, true);
  assert.deepEqual(results, []);
});

test('a learned skill cannot shadow a built-in, and a broken one says so when called', async () => {
  const r = await runSandboxed({
    code: `const a = await mineBlock();\ntry { await broken(); } catch (e) { return a + ' / ' + e.message; }`,
    timeoutMs: 2000,
    globals: () => ({ mineBlock: async () => 'built-in' }),
    learned: {
      skills: [
        { name: 'mineBlock', params: '', body: 'return "learned";' },
        { name: 'broken', params: '', body: 'return require("fs");' },
      ],
    },
  });
  assert.equal(r.ok, true, r.error);
  assert.match(r.returnValue!, /^built-in \/ The learned skill broken could not be loaded: Code rejected/);
});

// --- library ---------------------------------------------------------------------------------

test('definitions are validated: names, built-ins, sandbox rules, syntax, description', () => {
  const lib = new SkillLibrary(null, ['mineBlock', 'craftItem']);
  const bad: Array<[unknown, RegExp]> = [
    [def('Bad', 'return 1'), /not a valid skill name/],
    [def('mineBlock', 'return 1'), /taken by a built-in/],
    [def('bot', 'return 1'), /taken by a built-in/],
    [def('parseInt', 'return 1'), /taken by a built-in/],
    [def('sneaky', 'return process.env'), /process/],
    [def('broken', 'return (;'), /SyntaxError/],
    [{ ...def('nodesc', 'return 1'), description: '' }, /description/],
    [{ ...def('badParams', 'return 1'), params: 'a,\nb' }, /one line/],
    [{ ...def('badParams2', 'return 1'), params: 'a = require("x")' }, /require/],
    ['just a string', /must be an object/],
  ];
  for (const [input, re] of bad) {
    const r = lib.define(input, { turn: 1 });
    assert.equal(r.ok, false, JSON.stringify(input));
    if (!r.ok) assert.match(r.error, re);
  }
  assert.equal(lib.size, 0);
  const many = lib.defineAll([def('aaa', 'return 1'), def('bbb', 'return 1'), def('ccc', 'return 1'), def('ddd', 'return 1')], { turn: 1 });
  assert.deepEqual(many.map((r) => r.ok), [true, true, true, false]);
  assert.equal(lib.define({ ...def('withParams', 'return n'), params: ['n = 2', 'm'] }, { turn: 1 }).ok, true);
  assert.equal(lib.get('withParams')!.params, 'n = 2, m');
});

test('a skill is saved to disk only once a call succeeds; a reload brings it back with its record', () => {
  const dir = tmp();
  const lib = new SkillLibrary(dir, ['mineBlock']);
  const r = lib.define({ ...def('smeltIron', 'await sleep(1);\nreturn count;', { keywords: ['iron', 'furnace'] }), params: 'count = 3' }, { turn: 4, milestone: 'iron' });
  assert.equal(r.ok, true);
  assert.equal(lib.get('smeltIron')!.status, 'new');
  assert.equal(fs.existsSync(path.join(dir, 'smeltIron.js')), false);

  assert.equal(lib.recordResult('smeltIron', false, 'Error: no furnace', 4), undefined);
  assert.equal(fs.existsSync(path.join(dir, 'smeltIron.js')), false);
  assert.match(SkillLibrary.record(lib.get('smeltIron')!), /new, failed 1 of 1 calls; last error: Error: no furnace/);

  assert.equal(lib.recordResult('smeltIron', true, undefined, 5), 'saved');
  assert.equal(lib.recordResult('smeltIron', true, undefined, 6), undefined);
  lib.flush();
  const file = fs.readFileSync(path.join(dir, 'smeltIron.js'), 'utf8');
  assert.match(file, /^\/\/ Learned skill/);
  assert.match(file, /async function smeltIron\(count = 3\) \{\n  await sleep\(1\);\n  return count;\n\}\n$/);

  const again = new SkillLibrary(dir, ['mineBlock']).load();
  const s = again.get('smeltIron')!;
  assert.equal(s.status, 'verified');
  assert.equal(s.params, 'count = 3');
  assert.equal(s.body, 'await sleep(1);\nreturn count;');
  assert.deepEqual(s.keywords, ['iron', 'furnace']);
  assert.equal(s.milestone, 'iron');
  assert.deepEqual([s.stats.calls, s.stats.ok, s.stats.failed], [3, 2, 1]);
  assert.equal(SkillLibrary.record(s), 'worked 2 of 3 calls');
});

test('a new version replaces the old one but reaches the disk only when it works', () => {
  const dir = tmp();
  const lib = new SkillLibrary(dir);
  lib.define(def('chopTree', 'return "v1";'), { turn: 1 });
  lib.recordResult('chopTree', true, undefined, 1);
  const r = lib.define(def('chopTree', 'return "v2";'), { turn: 2 });
  assert.ok(r.ok && r.replaced && r.skill.version === 2);
  assert.equal(lib.get('chopTree')!.status, 'new');
  assert.match(fs.readFileSync(path.join(dir, 'chopTree.js'), 'utf8'), /v1/);
  lib.recordResult('chopTree', true, undefined, 2);
  assert.match(fs.readFileSync(path.join(dir, 'chopTree.js'), 'utf8'), /v2/);
  assert.equal(new SkillLibrary(dir).load().get('chopTree')!.version, 2);
});

test('the same definition sent again keeps the skill, its version and its record', () => {
  const lib = new SkillLibrary(tmp());
  lib.define(def('getIron', 'return "iron";'), { turn: 1 });
  lib.recordResult('getIron', true, undefined, 1);
  const r = lib.define(def('getIron', 'return "iron";'), { turn: 9 });
  assert.ok(r.ok && !r.replaced && r.unchanged && r.skill.version === 1);
  const s = lib.get('getIron')!;
  assert.equal(s.status, 'verified');
  assert.deepEqual([s.stats.calls, s.stats.ok], [1, 1]);
  assert.equal(s.definedTurn, 1);
});

test('hand-edited skill files load; unreadable ones are skipped', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'goHome.js'), '// my own\nasync function goHome(x = 0,\n  z = 0) {\n  await goTo(x, 64, z);\n  return "home";\n}\n');
  fs.writeFileSync(path.join(dir, 'notAFunction.js'), 'const x = 1;\n');
  fs.writeFileSync(path.join(dir, 'evil.js'), 'async function evil() { return process.exit(1); }\n');
  const lib = new SkillLibrary(dir).load();
  assert.deepEqual(lib.all().map((s) => s.name), ['goHome']);
  assert.equal(lib.get('goHome')!.params, 'x = 0, z = 0');
  assert.equal(lib.get('goHome')!.description, '(no description)');
  assert.ok('error' in parseSkillFile('nope('));
});

test('keyword retrieval ranks by name, keywords and description, and splits camelCase and snake_case', () => {
  assert.deepEqual(tokens('craftStonePickaxe iron_ingots Smelting'), ['craft', 'stone', 'pickaxe', 'iron', 'ingot', 'smelt']);
  const lib = new SkillLibrary(null);
  lib.define(def('craftStonePickaxe', 'return 1', { description: 'Craft a stone pickaxe from cobblestone', keywords: ['tool'] }), { turn: 1 });
  lib.define(def('smeltIron', 'return 1', { description: 'Smelt raw iron into iron ingots in a furnace', keywords: ['iron', 'furnace'] }), { turn: 1 });
  lib.define(def('buildShelter', 'return 1', { description: 'Dig into a hill and close the door with cobblestone', keywords: ['night', 'safe'] }), { turn: 1 });
  assert.deepEqual(lib.search('Iron pickaxe: smelt iron ingots and craft an iron pickaxe').map((s) => s.name), ['smeltIron', 'craftStonePickaxe']);
  assert.deepEqual(lib.search('make a stone pickaxe').map((s) => s.name)[0], 'craftStonePickaxe');
  assert.deepEqual(lib.search('survive the night').map((s) => s.name), ['buildShelter']);
  assert.deepEqual(lib.search('blaze rods'), []);
  // A skill that keeps failing drops below one that works.
  lib.define(def('smeltIronFast', 'return 1', { description: 'Smelt raw iron into iron ingots in a furnace', keywords: ['iron', 'furnace'] }), { turn: 1 });
  for (let i = 0; i < 4; i++) lib.recordResult('smeltIron', false, 'Error: x', 2);
  lib.recordResult('smeltIronFast', true, undefined, 2);
  assert.equal(lib.search('smelt iron')[0]!.name, 'smeltIronFast');
});

test('the prompt shows a small library whole, and for a big one the fresh skills plus the best matches', () => {
  const lib = new SkillLibrary(null);
  for (let i = 0; i < 12; i++) lib.define(def(`skill${i}Thing`, 'return 1', { description: `thing number ${i}` }), { turn: 1 });
  lib.define(def('smeltIron', 'return 1', { description: 'smelt iron ingots' }), { turn: 1 });
  lib.define(def('freshOne', 'return 1', { description: 'just written' }), { turn: 20 });
  const shown = lib.forPrompt('iron ingots', { turn: 21, limit: 4 });
  assert.deepEqual(shown.map((s) => s.name), ['freshOne', 'smeltIron']);
  const small = new SkillLibrary(null);
  small.define(def('aaaOne', 'return 1'), { turn: 1 });
  small.define(def('bbbTwo', 'return 1'), { turn: 1 });
  assert.equal(small.forPrompt('nothing matches', { turn: 30 }).length, 2);
});

// --- prompt, parser, scripted provider ---------------------------------------------------------

test('replies may carry skills; the prompt lists learned skills with their record', () => {
  const p = parseAction(JSON.stringify({ thought: 't', code: 'return 1', skills: [def('abc', 'return 1')] }));
  assert.ok(p.ok && Array.isArray(p.action.skills));
  const none = parseAction(JSON.stringify({ thought: 't', code: 'return 1', skills: [] }));
  assert.ok(none.ok && none.action.skills === undefined);

  const lib = new SkillLibrary(null);
  lib.define({ ...def('smeltIron', 'return 1'), params: 'count = 3' }, { turn: 1 });
  const base = { milestone: { id: 'x', title: 'X', goal: 'g', doneWhen: 'd', check: () => false }, milestoneNumber: 1, milestoneTotal: 1, snapshot: 's', recent: [], skills: [], events: [] };
  assert.match(buildTurnPrompt({ ...base, learned: { shown: lib.all(), total: 1 } }), /# Your learned skills \(all 1\)\n- smeltIron\(count = 3\) — does smeltIron \[new: saved to the library once a call succeeds\]/);
  assert.match(buildTurnPrompt({ ...base, learned: { shown: [], total: 0 } }), /# Your learned skills\nNone yet/);
  assert.match(buildTurnPrompt({ ...base, learned: { shown: lib.all(), total: 9 } }), /1 of 9, the most relevant; findSkills/);
});

test('the scripted provider defines a skill the first time and calls it from the library after that', () => {
  const req = (prompt: string): LLMRequest => ({ system: '', prompt, purpose: 'plan' });
  const first = JSON.parse(demoScript(req('[milestone:wooden_pickaxe]\n# Your learned skills\nNone yet.'), 0));
  assert.equal(first.skills[0].name, 'craftWoodenPickaxe');
  assert.equal(first.code, 'return await craftWoodenPickaxe();');
  const later = JSON.parse(demoScript(req('[milestone:wooden_pickaxe]\n# Your learned skills (all 1)\n- craftWoodenPickaxe() — ...'), 1));
  assert.equal(later.skills, undefined);
  assert.equal(later.code, 'return await craftWoodenPickaxe();');
  // Every scripted skill passes the library's checks.
  const lib = new SkillLibrary(null, ['mineBlock', 'craftItem', 'countItem']);
  for (const s of Object.values(SCRIPT_SKILLS)) assert.equal(lib.define(s, { turn: 1 }).ok, true, s.name);
});
