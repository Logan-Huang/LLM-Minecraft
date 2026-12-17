import { test } from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { advance, CURRICULUM, curriculumUntil, customGoalMilestone, hasPickaxe, hasTool, keepFor, parseItemTarget, regearTarget, trackStall, usesUpATurn, type CheckContext, type Milestone } from '../../src/goals/curriculum.js';
import { ProgressStore } from '../../src/goals/progress.js';
import { buildTurnPrompt } from '../../src/agent/prompts.js';
import { BASE_SKILLS } from '../../src/skills/base.js';
import { cooking } from '../../src/bot/cooking.js';
import { Vec3 } from 'vec3';

const mcData = minecraftData('26.1');

function ctx(inv: Record<string, number>, nearby: string[] = [], extra: Partial<CheckContext> = {}): CheckContext {
  const count = (name: string) => {
    if (name === 'log') return Object.entries(inv).reduce((s, [k, v]) => (k.endsWith('_log') ? s + v : s), 0);
    return inv[name] ?? 0;
  };
  let foodPoints = 0;
  for (const [k, v] of Object.entries(inv)) if (mcData.foodsByName[k] && !['chicken', 'rotten_flesh'].includes(k)) foodPoints += mcData.foodsByName[k]!.foodPoints * v;
  return {
    bot: {} as never,
    mcData,
    inv,
    count,
    has: (n, k = 1) => count(n) >= k,
    blockNearby: (n) => nearby.includes(n),
    dimension: 'overworld',
    worn: {},
    foodPoints,
    flags: {},
    ...extra,
  };
}

const M = (id: string) => CURRICULUM.find((m) => m.id === id)!;

test('milestone checks use inventory and world state', () => {
  const [wood, table, wooden, stone] = CURRICULUM;
  assert.equal(wood!.check(ctx({ oak_log: 4 })), false);
  assert.equal(wood!.check(ctx({ oak_log: 3, birch_log: 2 })), true);
  assert.equal(table!.check(ctx({})), false);
  assert.equal(table!.check(ctx({}, ['crafting_table'])), true);
  assert.equal(wooden!.check(ctx({ wooden_pickaxe: 1 })), true);
  assert.equal(stone!.check(ctx({ wooden_pickaxe: 1 })), false);
  assert.equal(stone!.check(ctx({ iron_pickaxe: 1 })), true);
  assert.equal(hasPickaxe(ctx({ golden_pickaxe: 1 }), 'stone'), false);
});

test('custom goals with an item amount are checked in code', () => {
  assert.deepEqual(parseItemTarget('collect 10 cobblestone', mcData), { name: 'cobblestone', count: 10 });
  assert.deepEqual(parseItemTarget('craft a stone pickaxe', mcData), { name: 'stone_pickaxe', count: 1 });
  assert.deepEqual(parseItemTarget('get 5 oak logs', mcData), { name: 'oak_log', count: 5 });
  assert.deepEqual(parseItemTarget('gather 8 logs', mcData), { name: 'log', count: 8 });
  assert.equal(parseItemTarget('build a nice house', mcData), null);
  const m = customGoalMilestone('collect 10 cobblestone', mcData);
  assert.equal(m.check(ctx({ cobblestone: 9 })), false);
  assert.equal(m.check(ctx({ cobblestone: 10 })), true);
  assert.equal(customGoalMilestone('build a nice house', mcData).check(ctx({})), false);
});

test('progress persists and resumes; corrupt files are set aside', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mc-progress-'));
  const a = ProgressStore.open(dir, undefined, false);
  a.state.milestoneIndex = 2;
  a.state.stats.llmCalls = 7;
  a.save();
  const b = ProgressStore.open(dir, undefined, false);
  assert.equal(b.state.milestoneIndex, 2);
  assert.equal(b.state.stats.llmCalls, 7);
  assert.equal(b.state.stats.runs, 2);
  assert.equal(ProgressStore.open(dir, undefined, true).state.milestoneIndex, 0);
  assert.equal(ProgressStore.open(dir, 'collect 3 dirt', false).state.milestoneIndex, 0);
  writeFileSync(path.join(dir, 'progress.json'), '{not json');
  assert.equal(ProgressStore.open(dir, undefined, false).state.milestoneIndex, 0);
});

test('turn prompt has goal, observation, failure details and rethink', () => {
  const prompt = buildTurnPrompt({
    milestone: CURRICULUM[3]!,
    milestoneNumber: 4,
    milestoneTotal: 4,
    subgoal: 'get cobblestone',
    snapshot: 'Position: x=0 y=64 z=0',
    recent: [{ turn: 9, subgoal: 'get cobblestone', ok: false, durationMs: 1200, error: 'SkillError: No stone within 48 blocks', inventoryDelta: 'no change', code: "await mineBlock('stone', 3)" }],
    skills: BASE_SKILLS,
    events: ['You died near (1, 2, 3)'],
    rethink: { subgoal: 'get cobblestone', errors: ['a', 'b', 'c'] },
  });
  for (const needle of ['[milestone:stone_pickaxe]', 'Done when', 'LAST ACTION FAILED', "await mineBlock('stone', 3)", 'Rethink required', 'You died', 'mineBlock(name, count = 1)']) {
    assert.ok(prompt.includes(needle), needle);
  }
});

test('the curriculum runs from wood to the dragon, every milestone with a check', () => {
  assert.deepEqual(CURRICULUM.map((m) => m.id), [
    'wood', 'crafting_table', 'wooden_pickaxe', 'stone_pickaxe', 'stone_sword', 'furnace', 'food', 'torches', 'bed',
    'iron_pickaxe', 'iron_armor', 'water_bucket', 'bow_arrows', 'diamond_pickaxe', 'obsidian', 'nether_portal', 'gold_helmet', 'enter_nether', 'blaze_rods',
    'ender_pearls', 'eyes_of_ender', 'stronghold', 'end_portal', 'enter_end', 'ender_dragon',
  ]);
  const ids = new Set<string>();
  for (const m of CURRICULUM) {
    for (const k of m.implies ?? []) assert.ok(ids.has(k), `${m.id} implies ${k}, which must come before it`);
    ids.add(m.id);
    assert.equal(m.check(ctx({})), false, `${m.id} must not pass on an empty inventory`);
  }
  // Every item a check asks for exists in this game version.
  for (const name of ['stone_sword', 'furnace', 'torch', 'iron_chestplate', 'shield', 'water_bucket', 'diamond_pickaxe', 'golden_helmet', 'raw_gold', 'gold_ingot', 'obsidian', 'blaze_rod', 'blaze_powder', 'ender_pearl', 'ender_eye', 'bow', 'arrow', 'string', 'flint', 'feather', 'snowball']) {
    assert.ok(mcData.itemsByName[name], name);
  }
  for (const name of ['nether_portal', 'end_portal_frame', 'end_portal', 'dragon_egg', 'gold_ore', 'deepslate_gold_ore']) assert.ok(mcData.blocksByName[name], name);
});

test('later milestone checks: tools, food, armour worn, dimensions, the dragon', () => {
  assert.equal(M('stone_sword').check(ctx({ wooden_sword: 1 })), false);
  assert.equal(M('stone_sword').check(ctx({ iron_sword: 1 })), true);
  assert.equal(hasTool(ctx({ golden_sword: 1 }), 'sword', 'stone'), false);
  assert.equal(M('furnace').check(ctx({}, ['furnace'])), true);
  assert.equal(M('food').check(ctx({ cooked_beef: 2 })), false); // 16 points
  assert.equal(M('food').check(ctx({ cooked_beef: 2, bread: 1 })), true); // 21
  assert.equal(M('food').check(ctx({ chicken: 20, rotten_flesh: 20 })), false);
  assert.equal(M('food').check(ctx({ cooked_beef: 3 })), true);
  assert.equal(M('torches').check(ctx({ torch: 8 })), true);
  assert.equal(M('bed').check(ctx({ white_wool: 3, oak_planks: 3 })), false);
  assert.equal(M('bed').check(ctx({ red_bed: 1 })), true);
  assert.equal(M('bed').check(ctx({}, ['white_bed'])), false, 'a bed standing nearby is not carried');
  assert.equal(M('iron_armor').check(ctx({ iron_chestplate: 1, shield: 1 })), false, 'carried, not worn');
  assert.equal(M('iron_armor').check(ctx({ iron_chestplate: 1, shield: 1 }, [], { worn: { chest: 'iron_chestplate' } })), true);
  assert.equal(M('iron_armor').check(ctx({ shield: 1 }, [], { worn: { chest: 'leather_chestplate' } })), false);
  assert.equal(M('iron_armor').check(ctx({ shield: 1 }, [], { worn: { chest: 'diamond_chestplate' } })), true);
  assert.equal(M('obsidian').check(ctx({ obsidian: 9 })), false);
  assert.equal(M('obsidian').check(ctx({ obsidian: 10 })), true);
  assert.equal(M('nether_portal').check(ctx({}, ['nether_portal'])), true);
  assert.equal(M('enter_nether').check(ctx({}, [], { dimension: 'the_nether' })), true);
  assert.equal(M('blaze_rods').check(ctx({ blaze_rod: 6, blaze_powder: 2 })), true);
  assert.equal(M('ender_pearls').check(ctx({ ender_pearl: 8, ender_eye: 4 })), true);
  assert.equal(M('eyes_of_ender').check(ctx({ ender_eye: 11 })), false);
  assert.equal(M('bow_arrows').check(ctx({ bow: 1, arrow: 31 })), false);
  assert.equal(M('bow_arrows').check(ctx({ bow: 1, arrow: 32 })), true);
  assert.equal(M('bow_arrows').check(ctx({ arrow: 64 })), false, 'arrows without a bow');
  assert.equal(M('bow_arrows').check(ctx({ snowball: 32 })), true);
  assert.equal(M('stronghold').check(ctx({}, ['end_portal_frame'])), true);
  assert.equal(M('end_portal').check(ctx({}, ['end_portal'])), true);
  assert.equal(M('enter_end').check(ctx({}, [], { dimension: 'the_end' })), true);
  assert.equal(M('ender_dragon').check(ctx({}, ['dragon_egg'])), false, 'an egg only counts in the End');
  assert.equal(M('ender_dragon').check(ctx({}, ['dragon_egg'], { dimension: 'the_end' })), true);
  assert.equal(M('ender_dragon').check(ctx({}, [], { flags: { dragonKilled: true } })), true);
});

test('milestones complete in order; a later one implies earlier ones only where it says so', () => {
  const run = (index: number, pass: string[]) => advance(CURRICULUM, index, (m: Milestone) => pass.includes(m.id)).map((d) => `${CURRICULUM[d.index]!.id}${d.implied ? '*' : ''}`);
  // A stone pickaxe implies the wood, the table and the wooden pickaxe (their items were used up).
  assert.deepEqual(run(0, ['stone_pickaxe']), ['wood*', 'crafting_table*', 'wooden_pickaxe*', 'stone_pickaxe']);
  // Several in a row complete at once, each by its own check...
  assert.deepEqual(run(4, ['stone_sword', 'furnace', 'food']), ['stone_sword', 'furnace', 'food']);
  // ...but an iron pickaxe found early does not skip food and torches.
  assert.deepEqual(run(5, ['furnace', 'iron_pickaxe']), ['furnace']);
  // Stumbling on a stronghold while still after blaze rods completes nothing.
  assert.deepEqual(run(18, ['stronghold']), []);
  // Entering the End implies the eyes, the stronghold and the portal.
  assert.deepEqual(run(18, ['enter_end']), ['blaze_rods*', 'ender_pearls*', 'eyes_of_ender*', 'stronghold*', 'end_portal*', 'enter_end']);
  // Diamonds and a portal don't skip the bow and arrows (blazes hover out of sword reach).
  assert.deepEqual(run(12, ['diamond_pickaxe', 'obsidian', 'nether_portal']), []);
  // Building the portal out of the obsidian implies the obsidian (and the diamond pickaxe, for the bucket method).
  assert.deepEqual(run(13, ['nether_portal']), ['diamond_pickaxe*', 'obsidian*', 'nether_portal']);
  // Going in doesn't skip the gold helmet: that is worn, or put off (set aside), on its own.
  assert.deepEqual(run(16, ['enter_nether']), []);
  assert.deepEqual(run(24, ['ender_dragon']), ['ender_dragon']);
  assert.deepEqual(run(25, ['ender_dragon']), []);
});

test('--until cuts the curriculum after a milestone', () => {
  assert.equal(curriculumUntil(undefined).length, CURRICULUM.length);
  assert.deepEqual(curriculumUntil('stone_pickaxe').map((m) => m.id), ['wood', 'crafting_table', 'wooden_pickaxe', 'stone_pickaxe']);
  assert.throws(() => curriculumUntil('nope'), /Unknown milestone "nope"/);
});

test('the turn prompt says what comes next and shows places and notes', () => {
  const p = buildTurnPrompt({
    milestone: M('iron_pickaxe'),
    milestoneNumber: 9,
    milestoneTotal: 22,
    upNext: ['Armour and shield', 'Water bucket'],
    memory: '# Places you know\n- base: (1, 2, 3) in the Overworld',
    snapshot: 'snap',
    recent: [],
    skills: BASE_SKILLS,
    events: [],
  });
  assert.match(p, /Milestone 9\/22: Iron pickaxe/);
  assert.match(p, /After that: Armour and shield, then Water bucket\./);
  assert.match(p, /# Observation\nsnap\n\n# Places you know\n- base/);
});

test('after losing everything in the Overworld, the basics come back before the current milestone', () => {
  const at = CURRICULUM.findIndex((m) => m.id === 'ender_pearls');
  const holds = (c: CheckContext) => (m: Milestone) => m.keep!(c);
  const geared = ctx({ diamond_pickaxe: 1, iron_sword: 1, cooked_beef: 4, shield: 1 }, [], { worn: { chest: 'iron_chestplate' } });
  assert.equal(regearTarget(CURRICULUM, at, 'overworld', holds(geared)), undefined);
  // Armour and shield lost (run 14 went on without them after its death): made again too, and a
  // chestplate picked up but not yet worn counts.
  const bare = ctx({ diamond_pickaxe: 1, iron_sword: 1, cooked_beef: 4 });
  assert.equal(regearTarget(CURRICULUM, at, 'overworld', holds(bare))!.id, 'iron_armor');
  assert.equal(regearTarget(CURRICULUM, at, 'overworld', holds(ctx({ diamond_pickaxe: 1, iron_sword: 1, cooked_beef: 4, iron_chestplate: 1 })))!.id, 'iron_armor');
  assert.equal(regearTarget(CURRICULUM, at, 'overworld', holds(ctx({ diamond_pickaxe: 1, iron_sword: 1, cooked_beef: 4, iron_chestplate: 1, shield: 1 }))), undefined);
  assert.equal(regearTarget(CURRICULUM, at, 'overworld', holds(ctx({ diamond_pickaxe: 1, iron_sword: 1, cooked_beef: 4, shield: 1 }, [], { worn: { chest: 'leather_chestplate' } })))!.id, 'iron_armor');
  const empty = ctx({});
  const again = regearTarget(CURRICULUM, at, 'overworld', holds(empty))!;
  assert.equal(again.id, 'stone_pickaxe');
  assert.match(again.title, /again/);
  assert.match(again.goal, /Ender pearls/);
  // A pickaxe back, then the weapon, then food; an axe counts as a weapon.
  assert.equal(regearTarget(CURRICULUM, at, 'overworld', holds(ctx({ stone_pickaxe: 1 })))!.id, 'stone_sword');
  assert.equal(regearTarget(CURRICULUM, at, 'overworld', holds(ctx({ stone_pickaxe: 1, stone_axe: 1 })))!.id, 'food');
  // A worn-out iron pickaxe is made again while the diamonds are still to come, not later.
  const noIron = holds(ctx({ stone_pickaxe: 1, iron_sword: 1, cooked_beef: 4, shield: 1, bow: 1, arrow: 32 }, [], { worn: { chest: 'iron_chestplate' } }));
  const diamonds = CURRICULUM.findIndex((m) => m.id === 'diamond_pickaxe');
  assert.equal(regearTarget(CURRICULUM, diamonds, 'overworld', noIron)!.id, 'iron_pickaxe');
  assert.equal(regearTarget(CURRICULUM, at, 'overworld', noIron), undefined);
  // The diamond pickaxe is made again while obsidian is still to come (recording 63), not later;
  // the iron pickaxe first, which diamond ore needs.
  const obsidian = CURRICULUM.findIndex((m) => m.id === 'obsidian');
  const noDiamond = holds(ctx({ iron_pickaxe: 1, iron_sword: 1, cooked_beef: 4, shield: 1, bow: 1, arrow: 32 }, [], { worn: { chest: 'iron_chestplate' } }));
  assert.equal(regearTarget(CURRICULUM, obsidian, 'overworld', noDiamond)!.id, 'diamond_pickaxe');
  assert.equal(regearTarget(CURRICULUM, obsidian, 'overworld', noIron)!.id, 'iron_pickaxe');
  // The obsidian lost before the portal is lit (recording 78): made again, with the pickaxes for it.
  const portal = CURRICULUM.findIndex((m) => m.id === 'nether_portal');
  assert.equal(portal, obsidian + 1);
  const kit = { diamond_pickaxe: 1, iron_sword: 1, cooked_beef: 4, shield: 1, bow: 1, arrow: 32, flint_and_steel: 1 };
  const chest = { worn: { chest: 'iron_chestplate' } };
  assert.equal(regearTarget(CURRICULUM, portal, 'overworld', holds(ctx(kit, [], chest)))!.id, 'obsidian');
  assert.match(regearTarget(CURRICULUM, portal, 'overworld', holds(ctx(kit, [], chest)))!.goal, /Nether portal/);
  assert.equal(regearTarget(CURRICULUM, portal, 'overworld', noDiamond)!.id, 'diamond_pickaxe');
  assert.equal(regearTarget(CURRICULUM, portal, 'overworld', noIron)!.id, 'iron_pickaxe');
  // Not with the obsidian carried, a lit portal near, or a frame (obsidian) close by to light; nor
  // for the pickaxes then, nor once the portal is done.
  assert.equal(regearTarget(CURRICULUM, portal, 'overworld', holds(ctx({ ...kit, obsidian: 10 }, [], chest))), undefined);
  assert.equal(regearTarget(CURRICULUM, portal, 'overworld', holds(ctx({ stone_pickaxe: 1, iron_sword: 1, cooked_beef: 4, shield: 1, bow: 1, arrow: 32, obsidian: 10 }, [], chest))), undefined);
  assert.equal(regearTarget(CURRICULUM, portal, 'overworld', holds(ctx(kit, ['nether_portal'], chest))), undefined);
  assert.equal(regearTarget(CURRICULUM, portal, 'overworld', holds(ctx(kit, ['obsidian'], chest))), undefined);
  assert.equal(regearTarget(CURRICULUM, portal + 1, 'overworld', holds(ctx(kit, [], chest))), undefined);
  assert.equal(regearTarget(CURRICULUM, portal + 1, 'overworld', noIron), undefined);
  assert.equal(regearTarget(CURRICULUM, obsidian, 'overworld', holds(ctx({ diamond_pickaxe: 1, iron_sword: 1, cooked_beef: 4, shield: 1, snowball: 32 }, [], { worn: { chest: 'iron_chestplate' } }))), undefined);
  // The bow and its arrows (or snowballs) before going back for the blazes, not for the pearls.
  const blazes = CURRICULUM.findIndex((m) => m.id === 'blaze_rods');
  const armed = { diamond_pickaxe: 1, iron_sword: 1, cooked_beef: 4, shield: 1 };
  const worn = { worn: { chest: 'iron_chestplate' } };
  assert.equal(regearTarget(CURRICULUM, blazes, 'overworld', holds(ctx(armed, [], worn)))!.id, 'bow_arrows');
  assert.equal(regearTarget(CURRICULUM, blazes, 'overworld', holds(ctx({ ...armed, bow: 1, arrow: 3 }, [], worn)))!.id, 'bow_arrows');
  const gold = { worn: { chest: 'iron_chestplate', head: 'golden_helmet' } };
  assert.equal(regearTarget(CURRICULUM, blazes, 'overworld', holds(ctx({ ...armed, bow: 1, arrow: 8 }, [], gold))), undefined);
  assert.equal(regearTarget(CURRICULUM, blazes, 'overworld', holds(ctx({ ...armed, snowball: 12 }, [], gold))), undefined);
  assert.equal(regearTarget(CURRICULUM, blazes + 1, 'overworld', holds(ctx(armed, [], worn))), undefined);
  // Then the gold helmet, worn, while the blaze rods are still to come (recording 75 went back in
  // without one); one carried but not on is put on by its turn. Not for the pearls.
  assert.equal(regearTarget(CURRICULUM, blazes, 'overworld', holds(ctx({ ...armed, bow: 1, arrow: 8 }, [], worn)))!.id, 'gold_helmet');
  assert.equal(regearTarget(CURRICULUM, blazes, 'overworld', holds(ctx({ ...armed, bow: 1, arrow: 8, golden_helmet: 1 }, [], worn)))!.id, 'gold_helmet');
  assert.equal(regearTarget(CURRICULUM, blazes + 1, 'overworld', holds(ctx({ ...armed, bow: 1, arrow: 8 }, [], worn))), undefined);
  // In the Nether only the arrows, once too few are left for one more blaze (recording 75 shot its 8
  // away and stayed by the fortress with its sword), and only while the blaze rods are still to come.
  // Not the gold helmet or a full quiver: one that went in with 8 arrows is not sent straight back.
  const nether = (c: CheckContext) => (m: Milestone) => keepFor(m, 'the_nether')!(c);
  assert.equal(regearTarget(CURRICULUM, blazes, 'the_nether', nether(ctx({ ...armed, bow: 1, arrow: 3 }, [], worn)))!.id, 'bow_arrows');
  assert.equal(regearTarget(CURRICULUM, blazes, 'the_nether', nether(ctx({ ...armed, bow: 1, arrow: 4 }, [], worn))), undefined);
  assert.equal(regearTarget(CURRICULUM, blazes, 'the_nether', nether(ctx({ ...armed, snowball: 7 }, [], worn))), undefined);
  assert.equal(regearTarget(CURRICULUM, blazes, 'the_nether', nether(ctx({ ...armed, snowball: 6 }, [], worn)))!.id, 'bow_arrows');
  assert.equal(regearTarget(CURRICULUM, blazes, 'the_nether', nether(empty))!.id, 'bow_arrows', 'nothing else is fetched from over there');
  assert.equal(regearTarget(CURRICULUM, blazes + 1, 'the_nether', nether(ctx({ ...armed, bow: 1 }, [], worn))), undefined);
  // After a death in the End, the water bucket and then the bow with its arrows (or snowballs) before
  // going back through the portal: a test bot went back with neither and endermen killed it there
  // again. Not before the stronghold or the portal, and not in the End itself.
  const dragon = CURRICULUM.findIndex((m) => m.id === 'ender_dragon');
  assert.equal(regearTarget(CURRICULUM, dragon, 'overworld', holds(ctx(armed, [], worn)))!.id, 'water_bucket');
  assert.equal(regearTarget(CURRICULUM, dragon, 'overworld', holds(ctx({ ...armed, water_bucket: 1, bow: 1, arrow: 4 }, [], worn)))!.id, 'bow_arrows');
  assert.equal(regearTarget(CURRICULUM, dragon, 'overworld', holds(ctx({ ...armed, water_bucket: 1, bow: 1, arrow: 8 }, [], worn))), undefined);
  assert.equal(regearTarget(CURRICULUM, dragon, 'overworld', holds(ctx({ ...armed, water_bucket: 1, snowball: 16 }, [], worn))), undefined);
  assert.equal(regearTarget(CURRICULUM, dragon, 'overworld', holds(empty))!.id, 'stone_pickaxe', 'the basics first');
  for (const id of ['stronghold', 'end_portal', 'enter_end']) {
    assert.equal(regearTarget(CURRICULUM, CURRICULUM.findIndex((m) => m.id === id), 'overworld', holds(ctx(armed, [], worn))), undefined, id);
  }
  assert.equal(regearTarget(CURRICULUM, dragon, 'the_end', holds(ctx(armed, [], worn))), undefined);
  // Not in the End, nor in the Nether for anything else, and not for milestones not reached yet.
  assert.equal(regearTarget(CURRICULUM, blazes, 'the_end', holds(empty)), undefined);
  assert.equal(regearTarget(CURRICULUM, at, 'the_nether', holds(empty)), undefined);
  assert.equal(regearTarget(CURRICULUM, CURRICULUM.findIndex((m) => m.id === 'stone_sword'), 'overworld', holds(ctx({ stone_pickaxe: 1 }))), undefined);
});

test('the gold helmet made again: turns with no gold in reach count only after 12', () => {
  const m = CURRICULUM.find((x) => x.id === 'gold_helmet')!;
  const aside = m.setAside!;
  assert.equal(aside.lookHere!(ctx({})), false);
  assert.equal(aside.lookHere!(ctx({}, ['deepslate_gold_ore'])), true);
  assert.equal(aside.lookHere!(ctx({ raw_gold: 3, gold_ingot: 2 })), true);
  const picks = (here: boolean) => {
    let t = trackStall(undefined, m.id, 0, aside.afterTurns, 3, here);
    let n = 1;
    while (!t.stalled && n < 50) {
      t = trackStall(t.track, m.id, 0, aside.afterTurns, 3, here);
      n++;
    }
    return n;
  };
  // On the way back to a portal deep down (recording 75's was 480 blocks off and 140 down).
  assert.equal(picks(false), 13);
  // Gold in reach and none got: given up after 5 picks, as before.
  assert.equal(picks(true), 5);
});

test('a milestone that stalls is set aside: 3 turns or more, the last 3 with no progress', () => {
  let t = trackStall(undefined, 'bed', 0, 3);
  assert.equal(t.stalled, false);
  // Wool 0 -> 1 on the first turn, then nothing for three.
  for (const [wool, stalled] of [[1, false], [1, false], [1, false], [1, true]] as Array<[number, boolean]>) {
    t = trackStall(t.track, 'bed', wool, 3);
    assert.equal(t.stalled, stalled, `wool ${wool} at pick ${t.track.turns}`);
  }
  // Progress resets the count; another milestone starts a fresh one.
  let u = trackStall(undefined, 'bed', 0, 3);
  for (const wool of [0, 0, 1, 1, 1]) u = trackStall(u.track, 'bed', wool, 3);
  assert.equal(u.stalled, false);
  assert.deepEqual(trackStall(u.track, 'iron_pickaxe', 0, 3).track, { id: 'iron_pickaxe', turns: 1, best: 0, sinceRise: 0 });
});

test('the bed is set aside for want of sheep and taken up again when sheep or 3 wool turn up', () => {
  const bed = CURRICULUM.find((m) => m.id === 'bed')!;
  assert.ok(bed.setAside);
  const ctx = (inv: Record<string, number>, sheepAt?: number, dimension = 'overworld') =>
    ({
      inv,
      dimension,
      bot: {
        entity: { position: { distanceTo: () => 0 } },
        entities: sheepAt === undefined ? {} : { 7: { name: 'sheep', position: { distanceTo: () => sheepAt } } },
      },
    }) as unknown as CheckContext;
  assert.equal(bed.setAside.progress(ctx({ white_wool: 2, black_wool: 1 })), 2);
  assert.equal(bed.setAside.resumeWhen(ctx({ white_wool: 1 })), false);
  assert.equal(bed.setAside.resumeWhen(ctx({ white_wool: 1 }, 40)), false);
  assert.equal(bed.setAside.resumeWhen(ctx({ white_wool: 1 }, 12)), true);
  assert.equal(bed.setAside.resumeWhen(ctx({ white_wool: 3 })), true);
  assert.equal(bed.setAside.resumeWhen(ctx({ white_wool: 3 }, 5, 'the_nether')), false);
});

test('the bow is not put off for a portal deep in a mine: it comes before the Nether', () => {
  // Recording 36 went in with only a sword and was killed by the blazes round a spawner. The bow is
  // set aside only after its turns with no chickens or spiders found.
  const bow = CURRICULUM.find((m) => m.id === 'bow_arrows')!;
  assert.equal(bow.setAside?.putOffWhen, undefined);
  assert.equal(bow.setAside?.afterTurns, 6);
});

test('the bow gets more turns near dusk and at night, while spiders are about or coming', () => {
  // Recording 43 set it aside at 10437 with no string, two minutes before dusk.
  const hold = M('bow_arrows').setAside!.inHand!;
  const at = (t: number) => ({ bot: { time: { timeOfDay: t } } as never });
  assert.equal(hold(ctx({}, [], at(10_437))), true, 'two minutes before dusk');
  assert.equal(hold(ctx({}, [], at(18_000))), true, 'midnight');
  assert.equal(hold(ctx({}, [], at(6_000))), false, 'noon: night is far off');
  assert.equal(hold(ctx({}, [], at(23_500))), false, 'dawn');
  assert.equal(hold(ctx({ bow: 1 }, [], at(18_000))), false, 'the bow is made: arrows need chickens, by day');
  assert.equal(hold(ctx({}, [], { ...at(18_000), dimension: 'the_nether' })), false);
  assert.equal(hold(ctx({})), false, 'no clock');
});

test('a turn on something else uses up none of a set-aside milestone\'s turns', () => {
  // Recording 44: the bow set aside "after 11 turns", 4 of them on the bow.
  const bow = M('bow_arrows').setAside!;
  for (const g of ['bow and arrows', 'climb to the surface', 'tunnel on', 'explore', 'get string from spiders', 'hunt chickens for feathers']) assert.equal(usesUpATurn(bow, g), true, g);
  for (const g of ['recover items', 'sleep', 'iron sword', 'leggings and boots', 'craft stone sword']) assert.equal(usesUpATurn(bow, g), false, g);
  assert.equal(usesUpATurn(bow, undefined), true, 'the first turn on it');
  const gold = M('gold_helmet').setAside!;
  assert.equal(usesUpATurn(gold, 'gold helmet'), true);
  assert.equal(usesUpATurn(gold, 'leggings and boots'), false);
  assert.equal(usesUpATurn(gold, 'collect logs'), false);
  const bed = M('bed').setAside!;
  assert.equal(usesUpATurn(bed, 'make a bed'), true);
  assert.equal(usesUpATurn(bed, 'recover items'), false);
});

test('the gold helmet: worn gold counts; taken up only where gold ore is close, before the Nether', () => {
  const gold = M('gold_helmet');
  assert.equal(gold.check(ctx({ golden_helmet: 1 })), false, 'carried, not worn');
  assert.equal(gold.check(ctx({}, [], { worn: { head: 'golden_helmet' } })), true);
  assert.equal(gold.check(ctx({}, [], { worn: { head: 'iron_helmet', feet: 'golden_boots' } })), true);
  assert.equal(gold.check(ctx({}, [], { worn: { head: 'iron_helmet' } })), false);
  const off = gold.setAside!.putOffWhen!;
  // Down at the lava where the portal was cast, with deepslate gold ore in reach: on with it.
  assert.equal(off(ctx({ diamond_pickaxe: 1 }, ['deepslate_gold_ore'])), false);
  // None within 32 blocks: put off, as a player picks gold up on the way rather than go looking.
  assert.equal(off(ctx({ diamond_pickaxe: 1 })), true);
  assert.equal(off(ctx({ raw_gold: 5 })), false, 'the gold is already carried');
  assert.equal(off(ctx({}, ['gold_ore'], { dimension: 'the_nether' })), true, 'in the Nether already');
  assert.equal(off(ctx({ blaze_rod: 2 }, ['gold_ore'])), true, 'back from the Nether: no use now');
  const back = gold.setAside!.resumeWhen;
  assert.equal(back(ctx({}, ['deepslate_gold_ore'])), true);
  assert.equal(back(ctx({})), false);
  assert.equal(back(ctx({ ender_eye: 12 }, ['gold_ore'])), false, 'on the way to the stronghold');
  assert.equal(back(ctx({ raw_gold: 6 })), true, 'the gold is carried: no ore needed');
});

test('the gold helmet: nuggets count nine to an ingot, and with five ingots carried it is made in the Nether too', () => {
  // Recording 88's bot went back into the Nether bare-headed with 23 nuggets from its gold ore in the bag.
  const gold = M('gold_helmet').setAside!;
  const nether = { dimension: 'the_nether' } as const;
  assert.equal(gold.putOffWhen!(ctx({ gold_nugget: 45 }, [], nether)), false, '45 nuggets: five ingots');
  assert.equal(gold.resumeWhen(ctx({ gold_nugget: 45 }, [], nether)), true);
  assert.equal(gold.putOffWhen!(ctx({ gold_nugget: 44 }, [], nether)), true, 'four ingots and 8 nuggets: not enough');
  assert.equal(gold.resumeWhen(ctx({ gold_nugget: 44 }, [], nether)), false);
  assert.equal(gold.resumeWhen(ctx({ gold_nugget: 18, gold_ingot: 3 }, [], nether)), true, 'nuggets and ingots together');
  assert.equal(gold.resumeWhen(ctx({ gold_nugget: 45, blaze_rod: 1 }, [], nether)), false, 'the rods had: no use now');
  // Gold ore in sight in the Nether is not enough: its ore drops nuggets, a few at a time.
  assert.equal(gold.resumeWhen(ctx({}, ['gold_ore'], nether)), false);
  assert.equal(gold.putOffWhen!(ctx({ gold_nugget: 27 }, ['gold_ore'])), false, 'in the Overworld, ore near');
});

test('the gold helmet: gold left cooking in a furnace near by counts as in hand', () => {
  // Side run 15: 4 gold ingots carried and the fifth still in the furnace, set aside for "no gold ore
  // near here"; into the Nether bare-headed, and killed by piglins 90 s later.
  const gold = M('gold_helmet').setAside!;
  const at = (x: number) => ({ game: { dimension: 'overworld' }, entity: { position: new Vec3(x, -55, 0) } }) as never;
  const c = ctx({ gold_ingot: 4 }, [], { bot: at(0) });
  assert.equal(gold.putOffWhen!(c), true, 'nothing in the furnace: put off');
  const rawInHand = gold.progress(ctx({ gold_ingot: 4, raw_gold: 1 }, [], { bot: at(0) }));
  cooking.set('3,-55,0', { pos: new Vec3(3, -55, 0), dim: 'overworld', input: 'raw_gold', count: 1 });
  try {
    assert.equal(gold.putOffWhen!(c), false);
    assert.equal(gold.inHand!(c), true);
    assert.equal(gold.resumeWhen(c), true);
    assert.ok(gold.progress(c) > rawInHand, 'into the furnace is progress');
    assert.equal(gold.putOffWhen!(ctx({ gold_ingot: 4 }, [], { bot: at(200) })), true, 'a furnace 200 blocks off is not at hand');
  } finally {
    cooking.clear();
  }
});

test('the gold helmet with the gold carried: smelting is progress, and it gets more turns', () => {
  // Recording 42: 6 raw gold, set aside twice for "no gold ore within reach" (a detour, then smelting
  // 6 raw into 4 ingots and 1 raw, which read as going down).
  const gold = M('gold_helmet').setAside!;
  assert.equal(gold.inHand!(ctx({ raw_gold: 6 })), true);
  assert.equal(gold.inHand!(ctx({ raw_gold: 1, gold_ingot: 4 })), true);
  assert.equal(gold.inHand!(ctx({ golden_helmet: 1 })), true);
  assert.equal(gold.inHand!(ctx({ raw_gold: 3 })), false);
  assert.ok(gold.progress(ctx({ raw_gold: 1, gold_ingot: 4 })) > gold.progress(ctx({ raw_gold: 6 })));
  assert.ok(gold.progress(ctx({ golden_helmet: 1 })) > gold.progress(ctx({ gold_ingot: 5 })));
  // Three times the turns: 4 turns without a rise doesn't stall it, 12 do.
  let track;
  let stalled = false;
  let turns = 0;
  while (!stalled && turns < 20) ({ track, stalled } = trackStall(track, 'gold_helmet', 6, gold.afterTurns * 3)), turns++;
  assert.equal(turns, 13);
});

test('the bow is set aside only after turns at the surface: recording 50 set it aside as it came out of a 120-block climb', async () => {
  const { underTheSky } = await import('../../src/goals/curriculum.js');
  const bow = CURRICULUM.find((m) => m.id === 'bow_arrows')!;
  assert.equal(bow.setAside!.lookHere, underTheSky);
  const after = bow.setAside!.afterTurns;
  // Seven turns climbing and tunnelling up from the portal, nothing for the bow on the way.
  let t = trackStall(undefined, 'bow_arrows', 0, after, 3, false);
  for (let i = 0; i < 6; i++) {
    t = trackStall(t.track, 'bow_arrows', 0, after, 3, false);
    assert.equal(t.stalled, false, `underground, pick ${t.track.turns}`);
  }
  // Out under the sky: two turns there are not yet a search, the third with nothing found is.
  for (const stalled of [false, false, true]) {
    t = trackStall(t.track, 'bow_arrows', 0, after, 3, true);
    assert.equal(t.stalled, stalled, `at the surface, ${t.track.looked} turns looked`);
  }
  // A climb that never gets there does not hold it for ever: three times its turns.
  let u = trackStall(undefined, 'bow_arrows', 0, after, 3, false);
  while (!u.stalled && u.track.turns < 40) u = trackStall(u.track, 'bow_arrows', 0, after, 3, false);
  assert.equal(u.track.turns - 1, 3 * after);
  // Under rock, out under the sky, under trees, in the Nether.
  const at = (dim: string, over: (y: number) => string) =>
    ({
      dimension: dim,
      bot: { entity: { position: { floored: () => ({ y: 60, offset: (_x: number, y: number) => ({ y: 60 + y }) }) } }, blockAt: (p: { y: number }) => ({ name: over(p.y), boundingBox: over(p.y) === 'air' ? 'empty' : 'block' }) },
    }) as unknown as CheckContext;
  assert.equal(underTheSky(at('overworld', (y) => (y === 75 ? 'stone' : 'air'))), false);
  assert.equal(underTheSky(at('overworld', () => 'air')), true);
  assert.equal(underTheSky(at('overworld', (y) => (y > 63 && y < 68 ? 'oak_leaves' : 'air'))), true);
  assert.equal(underTheSky(at('the_nether', () => 'air')), false);
});
