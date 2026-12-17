import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SCRIPT_SKILLS } from '../../src/llm/scripted.js';

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

/**
 * makeTorches with a bag and a world faked: `coalInSight` coal to mine (else mineBlock says none is in
 * sight, as it does with no seam showing), `trees` logs to cut. Smelting turns logs into charcoal.
 */
async function makeTorches(bag: Record<string, number>, world: { coalInSight: number; trees: number }) {
  const inv = new Map(Object.entries(bag));
  const calls: string[] = [];
  const add = (n: string, k: number) => inv.set(n, (inv.get(n) ?? 0) + k);
  const countItem = (n: string) => {
    if (n === 'coal') return (inv.get('coal') ?? 0) + (inv.get('charcoal') ?? 0);
    if (n === 'planks') return [...inv].filter(([k]) => k.endsWith('_planks')).reduce((s, [, v]) => s + v, 0);
    return inv.get(n) ?? 0;
  };
  const bot = { inventory: { items: () => [...inv].filter(([, v]) => v > 0).map(([name, count]) => ({ name, count })) } };
  const mineBlock = async (what: string, n: number) => {
    calls.push(`mineBlock ${what} ${n}`);
    if (what === 'coal') {
      if (!world.coalInSight) throw new Error('No coal in sight within 48 blocks. Try explore() first.');
      add('coal', Math.min(n, world.coalInSight));
    } else if (what === 'log') {
      if (!world.trees) throw new Error('No log within 48 blocks. Try explore() first.');
      add('oak_log', n);
    }
    return 'mined';
  };
  const craftItem = async (what: string, n: number) => {
    calls.push(`craftItem ${what} ${n}`);
    if (what === 'planks') {
      add('oak_log', -1);
      add('oak_planks', 4);
    } else if (what === 'stick') {
      add('oak_planks', -2);
      add('stick', 4);
    } else if (what === 'torch') {
      const k = Math.ceil(n / 4);
      let left = k;
      for (const c of ['coal', 'charcoal']) {
        const used = Math.min(inv.get(c) ?? 0, left);
        add(c, -used);
        left -= used;
      }
      add('stick', -k);
      add('torch', k * 4);
    }
    return 'crafted';
  };
  const smeltItem = async (what: string, _fuel: string, n: number) => {
    calls.push(`smeltItem ${what} ${n}`);
    add(what, -n);
    add('charcoal', n);
    add('oak_planks', -1);
    return 'smelted';
  };
  const inFurnace = () => 0;
  const code = SCRIPT_SKILLS.makeTorches.code;
  const run = new AsyncFunction('count', 'bot', 'countItem', 'mineBlock', 'craftItem', 'smeltItem', 'inFurnace', code);
  const result = await run(8, bot, countItem, mineBlock, craftItem, smeltItem, inFurnace).catch((e: Error) => `threw: ${e.message}`);
  return { result: String(result), calls, torches: inv.get('torch') ?? 0 };
}

const KIT = { oak_planks: 3, cooked_beef: 3, oak_log: 3, stick: 3 };

test('makeTorches: coal in sight is mined, as before', async () => {
  const r = await makeTorches({ ...KIT }, { coalInSight: 5, trees: 10 });
  assert.equal(r.result, 'torches: 8');
  assert.ok(!r.calls.some((c) => c.startsWith('smeltItem')), r.calls.join('; '));
});

test('makeTorches: no coal in sight, charcoal from the logs carried (side run 16 explored 22 times for coal)', async () => {
  const r = await makeTorches({ ...KIT }, { coalInSight: 0, trees: 10 });
  assert.equal(r.result, 'torches: 8', r.calls.join('; '));
  assert.ok(r.calls.includes('smeltItem oak_log 2'), r.calls.join('; '));
  assert.ok(!r.calls.some((c) => c.startsWith('mineBlock log')), 'three logs carried are enough: none cut');
});

test('makeTorches: no coal in sight and too few logs: a tree first, then charcoal', async () => {
  const r = await makeTorches({ oak_planks: 4, stick: 3 }, { coalInSight: 0, trees: 10 });
  assert.equal(r.result, 'torches: 8', r.calls.join('; '));
  assert.deepEqual(r.calls.slice(0, 3), ['mineBlock coal 2', 'mineBlock log 3', 'smeltItem oak_log 2']);
});

test('makeTorches: no coal and no tree in sight either: the coal failure stands (the planner goes to look elsewhere)', async () => {
  const r = await makeTorches({ oak_planks: 4, stick: 3 }, { coalInSight: 0, trees: 0 });
  assert.match(r.result, /^threw: No coal in sight within 48 blocks/);
});
