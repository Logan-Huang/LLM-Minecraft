import assert from 'node:assert/strict';
import { test } from 'node:test';
import { demoScript, SCRIPT_SKILLS } from '../../src/llm/scripted.js';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' as const });
const NO_FUEL = 'SkillError: No fuel (coal, charcoal, planks or logs) in inventory; nothing put in the furnace';

/** A water-bucket turn after a smelt with nothing to burn, at height `y`, under rock or not. */
const prompt = (y: number, o: { under?: boolean; recent?: string[] } = {}) =>
  `[milestone:water_bucket]\nPosition: x=-433.5 y=${y} z=426.5 (overworld, standing on stone${o.under ? ', under rock' : ''})\n` +
  'Equipped: hand=iron_pickaxe, offhand=shield, armor=iron_chestplate\nHealth: 20/20  Food: 20/20  Saturation: 5\n' +
  'Inventory (15 empty slots): cobblestone x169, raw_iron x4, iron_ingot x2, oak_planks x1, birch_planks x1, iron_pickaxe x1, stone_sword x1\n\n' +
  `# Recent actions (oldest first)\n${(o.recent ?? []).join('\n')}\nLAST ACTION FAILED: ${NO_FUEL}\n\n# Your learned skills\nNone yet.`;
const plan = (p: string) => JSON.parse(demoScript(req(p), 8)) as { subgoal: string; code: string };

test('no fuel under rock: branch-mine for coal before the logs at the surface (recording 88)', () => {
  // Recording 88: from under a hill's rock (y 64 to 80) it went for logs it could not reach, 9 turns in all.
  const r = plan(prompt(79, { under: true }));
  assert.equal(r.subgoal, 'get fuel');
  assert.match(r.code, /mineBlock\('coal', 3\)/);
  // Down a mine (y 30) too, before the climb for wood.
  assert.match(plan(prompt(30)).code, /mineBlock\('coal', 3\)/);
  // Once: after a coal branch that found none, wood as before.
  const tried = `Turn 31 [get fuel] FAILED in 52.0s → SkillError: No coal in sight within 48 blocks (branch-mined 48 blocks at y 79 and none showed). Try explore() first. | inventory: +40 cobblestone`;
  assert.doesNotMatch(plan(prompt(79, { under: true, recent: [tried] })).code, /mineBlock\('coal', 3\)/);
  // On the surface: coal in sight, else logs (unchanged). Below y 0, where there is no coal: up for wood.
  assert.match(plan(prompt(79)).code, /inSight\('coal_ore', 32\)[\s\S]*mineBlock\('log', 3\)/);
  assert.equal(plan(prompt(-20)).subgoal, 'climb to the surface');
});

/** getIronIngots(n) with a bag faked: mineBlock gets coal only when told there is some to branch to. */
async function getIronIngots(
  bag: Record<string, number>,
  world: { under: boolean; coal: boolean; trees: boolean; y?: number; dimension?: string; ironInSight?: boolean },
) {
  const inv = new Map(Object.entries(bag));
  const calls: string[] = [];
  const add = (name: string, k: number) => inv.set(name, (inv.get(name) ?? 0) + k);
  const countItem = (name: string) => {
    if (name === 'coal') return (inv.get('coal') ?? 0) + (inv.get('charcoal') ?? 0);
    if (name === 'planks') return [...inv].filter(([k]) => k.endsWith('_planks')).reduce((s, [, v]) => s + v, 0);
    if (name === 'log') return [...inv].filter(([k]) => k.endsWith('_log')).reduce((s, [, v]) => s + v, 0);
    return inv.get(name) ?? 0;
  };
  const mineBlock = async (what: string, n: number) => {
    calls.push(`mineBlock ${what} ${n}`);
    if (what === 'coal' && world.coal) add('coal', n);
    else if (what === 'log' && world.trees) add('oak_log', n);
    else throw new Error(`No ${what} within 48 blocks. Try explore() first.`);
    return 'mined';
  };
  const smeltItem = async (what: string, _fuel: string, n: number) => {
    calls.push(`smeltItem ${what} ${n}`);
    add(what, -n);
    add('iron_ingot', n);
    return 'smelted';
  };
  const bot = { entity: { position: { y: world.y ?? 20 } }, game: { dimension: world.dimension ?? 'minecraft:overworld' } };
  const inSight = (what: string) => (world.ironInSight && what === 'iron' ? { position: {} } : null);
  const digDown = async (y: number) => void calls.push(`digDown ${y}`);
  const climbUp = async (y: number) => void calls.push(`climbUp ${y}`);
  const fn = new AsyncFunction('n', 'countItem', 'inFurnace', 'smeltItem', 'mineBlock', 'inSight', 'underRock', 'bot', 'digDown', 'climbUp', SCRIPT_SKILLS.getIronIngots!.code);
  await fn(3, countItem, () => 0, smeltItem, mineBlock, inSight, () => world.under, bot, digDown, climbUp).catch(() => {});
  return calls;
}

test('getIronIngots: under rock with only the 2 planks kept for sticks, coal before logs (recording 88)', async () => {
  const bag = { raw_iron: 3, oak_planks: 1, birch_planks: 1 };
  const under = await getIronIngots(bag, { under: true, coal: true, trees: false });
  assert.deepEqual(under.slice(0, 2), ['mineBlock coal 2', 'smeltItem raw_iron 3']);
  // No coal down there: logs, as before.
  assert.deepEqual((await getIronIngots(bag, { under: true, coal: false, trees: true })).slice(0, 2), ['mineBlock coal 2', 'mineBlock log 2']);
  // At the surface: logs, no coal walk.
  assert.deepEqual((await getIronIngots(bag, { under: false, coal: true, trees: true })).slice(0, 1), ['mineBlock log 2']);
  // Wood enough to burn: neither.
  assert.deepEqual(await getIronIngots({ raw_iron: 3, oak_planks: 6 }, { under: true, coal: true, trees: true }), ['smeltItem raw_iron 3']);
});

test('getIronIngots: deep in the deepslate with no iron in sight, up toward y 16 first (recording 89)', async () => {
  // Recording 89's bot branch-mined 96 blocks at y -50 for a bucket's iron with none showing.
  const world = { under: true, coal: false, trees: false };
  assert.deepEqual((await getIronIngots({}, { ...world, y: -50 })).slice(0, 2), ['climbUp 16', 'mineBlock iron 3']);
  // Not at iron level (y -20 and up), nor with iron in sight, nor in the Nether, nor with the iron carried.
  assert.deepEqual((await getIronIngots({}, { ...world, y: -20 })).slice(0, 1), ['mineBlock iron 3']);
  assert.deepEqual((await getIronIngots({}, { ...world, y: -50, ironInSight: true })).slice(0, 1), ['mineBlock iron 3']);
  assert.deepEqual((await getIronIngots({}, { ...world, y: -50, dimension: 'minecraft:the_nether' })).slice(0, 1), ['mineBlock iron 3']);
  assert.ok(!(await getIronIngots({ raw_iron: 3, coal: 1 }, { ...world, y: -50 })).some((c) => c.startsWith('climbUp')));
  // High in the rock with none in sight: down to y 16, as before.
  assert.deepEqual((await getIronIngots({}, { ...world, y: 64 })).slice(0, 2), ['digDown 16', 'mineBlock iron 3']);
});
