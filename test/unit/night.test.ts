import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import type { IndexedData } from 'minecraft-data';
import { demoScript, failureBeforeInterruption } from '../../src/llm/scripted.js';
import type { LLMRequest } from '../../src/llm/types.js';
import { hideAndHeal, isNightTime, waitOutNight } from '../../src/skills/survival.js';
import type { SkillContext } from '../../src/skills/types.js';

const req = (prompt: string): LLMRequest => ({ system: '', prompt, purpose: 'plan' });

function prompt(o: { tick: number; y?: number; armour?: string; inventory?: string; since?: string; failure?: string; dim?: string; rock?: boolean }): string {
  return [
    '[milestone:iron_pickaxe]',
    o.since ? `# Since your last turn\n${o.since}\n` : '',
    '# Observation',
    `Position: x=10.5 y=${o.y ?? 64} z=3.5 (${o.dim ?? 'overworld'}, standing on grass_block${o.rock ? ', under rock' : ''})`,
    'Health: 20/20  Food: 20/20  Saturation: 5',
    `Time: night (${o.tick}/24000)`,
    `Equipped: hand=empty, offhand=empty, armor=${o.armour ?? 'none'}`,
    `Inventory (20 empty slots): ${o.inventory ?? 'stone_sword x1, stone_pickaxe x1, cobblestone x30, dirt x12'}`,
    '',
    o.failure ? `LAST ACTION FAILED: ${o.failure}` : '',
  ].join('\n');
}

const code = (p: string) => JSON.parse(demoScript(req(p), 0)).code as string;

test('scripted: night on the surface with no bed and no armour waits for morning', () => {
  assert.equal(code(prompt({ tick: 15000 })), 'return await waitOutNight();');
  // Not by day, nor in the last minutes of the night.
  assert.notEqual(code(prompt({ tick: 6000 })), 'return await waitOutNight();');
  assert.notEqual(code(prompt({ tick: 23000 })), 'return await waitOutNight();');
  // Down a mine it is dark anyway.
  assert.notEqual(code(prompt({ tick: 15000, y: 30 })), 'return await waitOutNight();');
  // So it is 70 blocks into a mountain, high as that is.
  assert.notEqual(code(prompt({ tick: 15000, y: 58, rock: true })), 'return await waitOutNight();');
  // Not in the Nether.
  assert.notEqual(code(prompt({ tick: 15000, dim: 'the_nether' })), 'return await waitOutNight();');
  // Armour (two pieces, worn or carried) and a real weapon: work on.
  assert.notEqual(code(prompt({ tick: 15000, armour: 'iron_chestplate', inventory: 'iron_sword x1, iron_boots x1, stone_pickaxe x1' })), 'return await waitOutNight();');
  // One piece is not enough.
  assert.equal(code(prompt({ tick: 15000, armour: 'iron_chestplate', inventory: 'stone_sword x1, stone_pickaxe x1' })), 'return await waitOutNight();');
  // A chestplate and a shield ("Armour and shield" done): work on.
  assert.notEqual(code(prompt({ tick: 15000, armour: 'iron_chestplate', inventory: 'stone_sword x1, stone_pickaxe x1, shield x1' })), 'return await waitOutNight();');
  // A bed: sleep instead.
  assert.equal(code(prompt({ tick: 15000, inventory: 'white_bed x1, stone_sword x1, stone_pickaxe x1' })), 'return await sleepInBed();');
  // Nowhere to dig in, or the rest was cut short: get on with the work.
  assert.notEqual(code(prompt({ tick: 15000, failure: 'SkillError: No spot to dig in within 5 blocks of (1, 2, 3): liquid next to the hole.' })), 'return await waitOutNight();');
  assert.notEqual(
    code(prompt({ tick: 15000, since: '- Waited out the night near (1, 64, 2) from time 14000 to 14800 (0.7 min; it could not dig in there); health 20 → 20/20.' })),
    'return await waitOutNight();',
  );
});

/** Flat dirt up to y 63, air above; the bot stands at y 64. */
function flatBot(timeOfDay: number, dimension = 'overworld') {
  const blockAt = (p: Vec3) =>
    p.y <= 63
      ? { name: 'dirt', type: 1, boundingBox: 'block', diggable: true, position: p, digTime: () => 750 }
      : { name: 'air', type: 0, boundingBox: 'empty', diggable: false, position: p };
  const bot = {
    time: { timeOfDay },
    game: { dimension },
    entity: { position: new Vec3(0.5, 64, 0.5) },
    blockAt,
    digTime: () => 750,
    inventory: { items: () => [{ name: 'dirt', type: 1, count: 10 }] },
  } as unknown as Bot;
  const mcData = { blocks: { 1: { drops: [1] } }, items: { 1: { name: 'dirt' } }, blocksByName: { dirt: { boundingBox: 'block' } }, foodsByName: {} } as unknown as IndexedData;
  return { bot, mcData };
}

function ctxFor(bot: Bot, mcData: IndexedData, rest?: () => void): SkillContext {
  return { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: () => {}, restUntilDay: rest };
}

test('scripted: no sleeping while the bow waits on string; the night is when the spiders are out', () => {
  const bow = (inv: string) =>
    code(prompt({ tick: 15000, armour: 'iron_chestplate', inventory: inv }).replace('[milestone:iron_pickaxe]', '[milestone:bow_arrows]'));
  const kit = 'white_bed x1, iron_sword x1, iron_leggings x1, iron_boots x1, stone_pickaxe x1, shield x1';
  assert.notEqual(bow(kit), 'return await sleepInBed();');
  assert.match(bow(kit), /getString\(3\)/);
  assert.notEqual(bow(`${kit}, string x2`), 'return await sleepInBed();');
  // The string is there, or the bow made: sleep as before.
  assert.equal(bow(`${kit}, string x3`), 'return await sleepInBed();');
  assert.equal(bow(`${kit}, bow x1, arrow x10`), 'return await sleepInBed();');
  // Another milestone before the bow, in armour with a good sword up top: a turn after spiders
  // rather than sleep (recording 54 slept through its night with 2 string and never made the bow).
  const other = (inv: string, o: { y?: number; rock?: boolean; since?: string; armour?: string } = {}) =>
    code(prompt({ tick: 15000, armour: o.armour ?? 'iron_chestplate', inventory: inv, y: o.y, rock: o.rock, since: o.since }));
  assert.equal(other(kit), 'return await getString(3);');
  assert.equal(other(`${kit}, string x2`), 'return await getString(3);');
  // The string there, or the bow made: sleep as before.
  assert.equal(other(`${kit}, string x3`), 'return await sleepInBed();');
  assert.equal(other(`${kit}, bow x1, arrow x40`), 'return await sleepInBed();');
  // Down a mine, or in less than three pieces of armour: sleep as before.
  assert.equal(other(kit, { y: 20 }), 'return await sleepInBed();');
  // But down a mine with the Nether next, early in the night: up to the surface for the spiders
  // (recording 65 slept at y -55 in its obsidian mine and went into the Nether with no bow).
  const late = (m: string, o: { tick?: number; y?: number; rock?: boolean; inv?: string; recent?: string } = {}) => {
    const p = prompt({ tick: o.tick ?? 15000, y: o.y ?? -55, rock: o.rock, armour: 'iron_chestplate', inventory: o.inv ?? kit }).replace('[milestone:iron_pickaxe]', `[milestone:${m}]`);
    return code(o.recent ? p.replace('# Observation', `# Recent actions\n${o.recent}\n\n# Observation`) : p);
  };
  for (const m of ['obsidian', 'nether_portal', 'gold_helmet', 'enter_nether']) assert.equal(late(m), 'return await climbUp(300);', m);
  // A climb that ran out of time, still in the rock at y 64 under a mountain: on up while it is night
  // (recording 67 stopped at y 64 in the rock three times and slept there).
  const upOn = 'Turn 9 [up for the spiders] OK in 54.0s → Climbed from y -60 to y 64 at (0, 64, 0) (62 steps, 61 of them straight up) (stopped to stay within the time limit; call again to go on) | inventory: no change';
  assert.equal(late('enter_nether', { y: 64, rock: true, recent: upOn }), 'return await climbUp(300);');
  assert.equal(late('enter_nether', { y: 64, rock: true, recent: upOn, tick: 20500 }), 'return await climbUp(300);');
  // A stone pickaxe made between two calls of the climb, or the climb begun before the night: on up
  // all the same (recording 85's bot went back down 58 blocks for the blaze rods after such a pickaxe).
  const remade = 'Turn 10 [remake pickaxe] OK in 15.0s → Crafted 1 stone_pickaxe (now have 1) | inventory: +1 stone_pickaxe, -3 cobblestone';
  assert.equal(late('blaze_rods', { y: 78, rock: true, recent: `${upOn}\n${remade}` }), 'return await climbUp(300);');
  assert.equal(late('enter_nether', { y: 78, rock: true, recent: upOn.replace('up for the spiders', 'up before the night') }), 'return await climbUp(300);');
  assert.notEqual(late('blaze_rods', { y: 78, rock: true, recent: `${upOn}\n${remade}\n${remade}\n${remade}` }), 'return await climbUp(300);');
  // Out under the sky, near dawn, or a climb that ended: the climb is over.
  assert.equal(late('enter_nether', { y: 70, recent: upOn }), 'return await getString(3);');
  assert.equal(late('enter_nether', { y: 64, rock: true, recent: upOn, tick: 21500 }), 'return await sleepInBed();');
  const upDone = 'Turn 9 [up for the spiders] OK in 14.0s → Climbed from y 47 to y 75 at (0, 75, 0) (17 steps, 13 of them straight up) (open sky overhead) | inventory: no change';
  assert.equal(late('enter_nether', { y: 64, rock: true, recent: upDone }), 'return await sleepInBed();');
  // Late in the night, inside a mountain, with the string or the bow, or after a failed climb: sleep.
  assert.equal(late('obsidian', { tick: 20000 }), 'return await sleepInBed();');
  assert.equal(late('obsidian', { y: 58, rock: true }), 'return await sleepInBed();');
  assert.equal(late('obsidian', { inv: `${kit}, string x3` }), 'return await sleepInBed();');
  assert.equal(late('obsidian', { inv: `${kit}, bow x1` }), 'return await sleepInBed();');
  const failedUp = 'Turn 9 [up for the spiders] FAILED in 40.0s → Stuck: lava overhead | inventory: no change';
  assert.equal(late('obsidian', { recent: failedUp }), 'return await sleepInBed();');
  // Up top already: the night hunt itself.
  assert.equal(late('obsidian', { y: 70 }), 'return await getString(3);');
  assert.equal(other('white_bed x1, iron_sword x1, stone_pickaxe x1', { armour: 'iron_chestplate' }), 'return await sleepInBed();');
  // Three looks round with no spider found: sleep after all.
  const none = 'Turn 9 [spiders for string] OK in 31.0s → String: 2/3 (killed 0 spiders, cut 0 cobwebs); no spiders or cobwebs in sight | inventory: no change';
  const p3 = prompt({ tick: 15000, armour: 'iron_chestplate', inventory: kit }).replace('# Observation', `# Recent actions\n${none}\n${none}\n${none}\n\n# Observation`);
  assert.equal(code(p3), 'return await sleepInBed();');
  // But three looks by day (for the bow) are no night hunt: after spiders at night all the same
  // (recording 55's bot, back on its stone pickaxe after its iron one broke, slept so).
  const day = 'Turn 9 [bow and arrows] OK in 31.0s → String: 0/3 (killed 0 spiders, cut 0 cobwebs); no spiders or cobwebs in sight | inventory: no change';
  const d3 = prompt({ tick: 15000, armour: 'iron_chestplate', inventory: kit }).replace('# Observation', `# Recent actions\n${day}\n${day}\n${day}\n\n# Observation`);
  assert.equal(code(d3), 'return await getString(3);');
});

test('waitOutNight: asks the loop to rest at night, refuses by day or with nowhere to dig', async () => {
  const night = flatBot(15000);
  assert.equal(isNightTime(night.bot), true);
  let asked = 0;
  const note = await waitOutNight(ctxFor(night.bot, night.mcData, () => asked++));
  assert.equal(asked, 1);
  assert.match(note, /Stopping for the night \(time 15000\).*covered hole here/);

  const day = flatBot(3000);
  assert.equal(isNightTime(day.bot), false);
  await assert.rejects(waitOutNight(ctxFor(day.bot, day.mcData, () => asked++)), /It is day/);
  const nether = flatBot(15000, 'the_nether');
  assert.equal(isNightTime(nether.bot), false);
  await assert.rejects(waitOutNight(ctxFor(nether.bot, nether.mcData, () => asked++)), /no night in the the_nether/);
  await assert.rejects(waitOutNight(ctxFor(night.bot, night.mcData)), /needs the agent loop/);
  assert.equal(asked, 1);

  // Standing on a floating platform (air under the top block): no hole three deep anywhere close.
  const platform = flatBot(15000);
  (platform.bot as unknown as { blockAt: (p: Vec3) => unknown }).blockAt = (p: Vec3) =>
    p.y === 63 ? { name: 'dirt', type: 1, boundingBox: 'block', diggable: true, position: p } : { name: 'air', type: 0, boundingBox: 'empty', position: p };
  await assert.rejects(waitOutNight(ctxFor(platform.bot, platform.mcData, () => asked++)), /No spot to dig in within 5 blocks/);
  assert.equal(asked, 1);
});

test('scripted: no iron in reach on the surface digs down to iron level; deep down it does not', () => {
  const failure = 'SkillError: No iron within 48 blocks that the bot could reach (66 more deep under water, too far down to dive for). Try explore() first.';
  assert.equal(code(prompt({ tick: 6000, failure })), 'return await digDown(16);');
  assert.notEqual(code(prompt({ tick: 6000, y: 16, failure })), 'return await digDown(16);');
  // No pickaxe to dig with.
  assert.notEqual(code(prompt({ tick: 6000, failure, inventory: 'stone_sword x1, dirt x12' })), 'return await digDown(16);');
});

test('scripted: down at iron level under rock, no iron in sight or out of time: mine on, not explore up (recording 89)', () => {
  const noIron = 'SkillError: No iron in sight within 48 blocks. Try explore() first.';
  const timeout = 'ActionTimeoutError: Action timed out after 60s and was stopped. Split the work into smaller steps.';
  const at = (milestone: string, o: Parameters<typeof prompt>[0], recent: string[] = []) => {
    let p = prompt(o).replace('[milestone:iron_pickaxe]', `[milestone:${milestone}]`);
    if (recent.length) p = p.replace('LAST ACTION FAILED', `# Recent actions (oldest first)\n${recent.join('\n')}\nLAST ACTION FAILED`);
    return code(p);
  };
  const dry = (n: number) =>
    `Turn ${n} [iron armour] FAILED in 50.0s → SkillError: No iron in sight within 48 blocks (branch-mined 32 blocks at y 8 and none showed). Try explore() first. | inventory: +40 cobblestone`;
  for (const [milestone, skill] of [['iron_pickaxe', 'makeIronPickaxe'], ['iron_armor', 'makeIronArmor'], ['water_bucket', 'makeWaterBucket']]) {
    for (const failure of [noIron, timeout]) {
      // Recording 89's bot at y 8, iron mined there a turn before: the skill again (it branch-mines when none shows).
      assert.equal(at(milestone, { tick: 6000, y: 8, rock: true, failure }), `return await ${skill}();`, `${milestone}: ${failure}`);
      assert.equal(at(milestone, { tick: 6000, y: 8, rock: true, failure }, [dry(1), dry(2)]), `return await ${skill}();`);
    }
    // Three calls in a row branch-mined with none showing: look somewhere else.
    assert.equal(at(milestone, { tick: 6000, y: 8, rock: true, failure: noIron }, [dry(1), dry(2), dry(3)]), `return await explore('random', 48);`);
    // Not under rock, or down among the lava and the deep dark: as before.
    assert.equal(at(milestone, { tick: 6000, y: 8, failure: noIron }), `return await explore('random', 48);`);
    assert.equal(at(milestone, { tick: 6000, y: -50, rock: true, failure: noIron }), `return await explore('random', 48);`);
    // High up in the rock: down to iron level, as before.
    assert.equal(at(milestone, { tick: 6000, y: 30, rock: true, failure: noIron }), 'return await digDown(16);');
  }
});

test('scripted: no spare stone pickaxe with one plank and no sticks or logs', () => {
  // A sword in the bag throughout: with none, one is made first (recording 87).
  const p = (inventory: string) =>
    prompt({ tick: 6000, y: 30, inventory: `stone_sword x1, ${inventory}` }).replace('[milestone:iron_pickaxe]', '[milestone:nether_portal]');
  const spare = 'return await craftStonePickaxe();';
  assert.notEqual(code(p('iron_pickaxe x1, cobblestone x64, spruce_planks x1, obsidian x10')), spare);
  assert.ok(code(p('iron_pickaxe x1, cobblestone x64, spruce_planks x2, obsidian x10')).includes('craftStonePickaxe'));
  assert.ok(code(p('iron_pickaxe x1, cobblestone x64, oak_log x1, obsidian x10')).includes('craftStonePickaxe'));
  // With a diamond pickaxe, none: it digs everything.
  assert.ok(!code(p('iron_pickaxe x1, diamond_pickaxe x1, cobblestone x64, oak_log x1, obsidian x10')).includes('craftStonePickaxe'));
});

test('scripted: no spare stone pickaxe from the sticks the diamond pickaxe needs', () => {
  const p = (inventory: string) =>
    prompt({ tick: 6000, y: 30, inventory: `stone_sword x1, ${inventory}` }).replace('[milestone:iron_pickaxe]', '[milestone:diamond_pickaxe]');
  const spare = 'return await craftStonePickaxe();';
  // Two sticks: those are the diamond pickaxe's.
  assert.notEqual(code(p('iron_pickaxe x1, cobblestone x64, stick x2, crafting_table x1')), spare);
  assert.notEqual(code(p('iron_pickaxe x1, cobblestone x64, stick x3')), spare);
  // Wood for both (2 planks make 4 sticks).
  assert.ok(code(p('iron_pickaxe x1, cobblestone x64, oak_planks x2')).includes('craftStonePickaxe'));
  assert.ok(code(p('iron_pickaxe x1, cobblestone x64, stick x4, crafting_table x1')).includes('craftStonePickaxe'));
  assert.ok(code(p('iron_pickaxe x1, cobblestone x64, stick x2, oak_planks x2')).includes('craftStonePickaxe'));
  assert.ok(code(p('iron_pickaxe x1, cobblestone x64, oak_log x1')).includes('craftStonePickaxe'));
});

test('scripted: a second stone pickaxe past the iron one, from wood to spare (side run 17)', () => {
  const p = (inventory: string, milestone = 'diamond_pickaxe') =>
    prompt({ tick: 6000, y: -50, inventory: `stone_sword x1, ${inventory}` }).replace('[milestone:iron_pickaxe]', `[milestone:${milestone}]`);
  // One stone pickaxe and wood for the diamond pickaxe's sticks and two more: a second.
  assert.ok(code(p('iron_pickaxe x1, stone_pickaxe x1, cobbled_deepslate x64, oak_log x1')).includes('craftStonePickaxe'));
  assert.ok(code(p('iron_pickaxe x1, stone_pickaxe x1, cobbled_deepslate x64, stick x6')).includes('craftStonePickaxe'));
  // Only the diamond pickaxe's sticks and one stone pickaxe's: none.
  assert.ok(!code(p('iron_pickaxe x1, stone_pickaxe x1, cobbled_deepslate x64, stick x4')).includes('craftStonePickaxe'));
  // Two already: none.
  assert.ok(!code(p('iron_pickaxe x1, stone_pickaxe x2, cobbled_deepslate x64, oak_log x1')).includes('craftStonePickaxe'));
  // Past the diamond pickaxe's sticks (obsidian stage): 4 sticks do.
  assert.ok(code(p('iron_pickaxe x1, stone_pickaxe x1, cobbled_deepslate x64, stick x4, obsidian x2', 'obsidian')).includes('craftStonePickaxe'));
});

test('scripted: a bed with no room is not iron out of range; iron carried is smelted, not explored for (side run 17)', () => {
  const bed = 'SkillError: Could not place the bed (no spot within 12 blocks with room for a bed (2 blocks long, dry, on solid ground)). Move to open dry ground and try again.';
  const far = 'SkillError: No iron in sight within 48 blocks that the bot could reach (2 block(s) left be: a walk to them failed in the last 5 minutes). Try explore() first.';
  const p = (inventory: string, failure: string, milestone = 'iron_pickaxe') =>
    prompt({ tick: 6000, y: 38, rock: true, failure, inventory: `stone_sword x1, stone_pickaxe x1, cobblestone x30, ${inventory}` }).replace(
      '[milestone:iron_pickaxe]',
      `[milestone:${milestone}]`,
    );
  assert.ok(code(p('raw_iron x6, iron_ingot x1', bed)).includes('makeIronPickaxe'));
  assert.ok(!code(p('dirt x3', bed)).includes('explore'));
  // Out of range, but the iron for it is in the bag already.
  assert.ok(code(p('raw_iron x3', far)).includes('makeIronPickaxe'));
  assert.ok(code(p('iron_pickaxe x1, raw_iron x5, iron_ingot x3', far, 'iron_armor')).includes('makeIronArmor'));
  // Too little of it: down to iron level for more, as before.
  assert.equal(code(p('raw_iron x1', far)), 'return await digDown(16);');
  assert.equal(code(p('iron_pickaxe x1, raw_iron x5', far, 'iron_armor')), 'return await digDown(16);');
});

test('scripted: no second try at a spare stone pickaxe soon after one failed', () => {
  const spare = 'return await craftStonePickaxe();';
  const p = (recent: string, failure?: string) =>
    prompt({ tick: 6000, y: 30, inventory: 'stone_sword x1, iron_pickaxe x1, cobblestone x64, stick x4', failure })
      .replace('[milestone:iron_pickaxe]', '[milestone:iron_armor]')
      .replace('# Observation', `# Recent actions (oldest first)\n${recent}\n\n# Observation`);
  const failed = 'Turn 26 [spare stone pickaxe] FAILED in 0.1s → SkillError: This recipe needs a crafting table | inventory: no change';
  const logs = 'Turn 27 [collect logs] FAILED in 56.0s → SkillError: Could not mine any log: Reaching oak_log took longer than 30s | inventory: no change';
  assert.ok(code(p('Turn 25 [find iron] OK in 57.0s → Climbed | inventory: +1 raw_iron')).includes('craftStonePickaxe'));
  assert.notEqual(code(p(`${failed}\n${logs}`, 'SkillError: Could not mine any log: Reaching oak_log took longer than 30s')), spare);
});

test('scripted: a log short for planks cuts logs, rather than call the same skill again', () => {
  const failure = 'SkillError: Missing ingredients for 8 oak_planks: 1 more oak_log (need 2, have 1)';
  const p = prompt({ tick: 6000, y: 70, failure, inventory: 'stone_sword x1, iron_pickaxe x1, iron_chestplate x1, iron_ingot x3, oak_log x1' }).replace(
    '[milestone:iron_pickaxe]',
    '[milestone:iron_armor]',
  );
  assert.equal(code(p), "return await mineBlock('log', 3);");
});

test('scripted: a warden sends the bot out of the deep dark and away, whatever the milestone', () => {
  const p = prompt({ tick: 6000, y: -54, failure: 'ActionAbortedError: Interrupted by reflex: warden nearby' }).replace('[milestone:iron_pickaxe]', '[milestone:obsidian]');
  assert.equal(code(p), "return await explore('random', 64);");
});

test('scripted: looking for lava keeps one tunnelling heading, and leaves sculk; the code parses', () => {
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...a: string[]) => unknown;
  const failure = 'SkillError: No lava to fill the bucket with (no lava source within 64 blocks with air above it)';
  const c = code(prompt({ tick: 6000, y: -54, failure }).replace('[milestone:iron_pickaxe]', '[milestone:obsidian]'));
  assert.match(c, /tunnel\('ahead', 32\)/);
  assert.match(c, /sculk/);
  assert.doesNotThrow(() => new AsyncFunction('bot', 'digDown', 'tunnel', 'explore', c));
});

test('scripted: night with no bed, while the work is underground, goes down a mine instead of waiting', () => {
  const inv = 'stone_sword x1, stone_pickaxe x1, cobblestone x30, spruce_log x3';
  assert.equal(code(prompt({ tick: 15000, inventory: inv })), 'return await digDown(16);');
  // No wood for sticks: wait, as before.
  assert.equal(code(prompt({ tick: 15000, inventory: 'stone_sword x1, stone_pickaxe x1, cobblestone x30' })), 'return await waitOutNight();');
  // Surface work (food): wait.
  assert.equal(code(prompt({ tick: 15000, inventory: inv }).replace('[milestone:iron_pickaxe]', '[milestone:food]')), 'return await waitOutNight();');
  // The way down failed: wait instead of trying the same again.
  assert.equal(code(prompt({ tick: 15000, inventory: inv, failure: 'SkillError: No safe way down from (1, 64, 2)' })), 'return await waitOutNight();');
});

test('scripted: torches or the bed to make at night: down a mine; down there, iron for the bed, and a tunnel when nothing is in reach', () => {
  const inv = 'stone_sword x1, stone_pickaxe x1, cobblestone x30, spruce_log x3';
  const at = (m: string, o: Parameters<typeof prompt>[0]) => code(prompt(o).replace('[milestone:iron_pickaxe]', `[milestone:${m}]`));
  assert.equal(at('torches', { tick: 15000, inventory: inv }), 'return await digDown(16);');
  assert.equal(at('bed', { tick: 15000, inventory: inv }), 'return await digDown(16);');
  // Down there: the iron pickaxe, not the sheep up top in the dark.
  assert.match(at('bed', { tick: 15000, y: 48, inventory: inv }), /makeIronPickaxe\(\)/);
  // By day down there: the bed's own plan (up to the sheep).
  assert.match(at('bed', { tick: 6000, y: 48, inventory: inv }), /makeBed\(\)/);
  // Nothing in reach down there at night: a tunnel on, not explore (which climbs out into the night).
  assert.equal(at('torches', { tick: 15000, y: 48, inventory: inv, failure: 'SkillError: No coal_ore within 48 blocks' }), "return await tunnel('ahead', 16);");
  // Ore is now looked for only in sight (the code of 17 December): the same.
  assert.equal(at('torches', { tick: 15000, y: 48, inventory: inv, failure: 'SkillError: No coal_ore in sight within 48 blocks (branch-mined 32 blocks at y 48 and none showed). Try explore() first.' }), "return await tunnel('ahead', 16);");
  // With an iron pickaxe already: the bed's plan.
  assert.match(at('bed', { tick: 15000, y: 48, inventory: `${inv}, iron_pickaxe x1` }), /makeBed\(\)/);
});

test('scripted: a remedy cut short by a reflex goes on next turn', () => {
  const recent = (lines: string[]) =>
    `${prompt({ tick: 6000, y: 70, inventory: 'stone_sword x1, stone_pickaxe x1, chicken x2' })}\n# Recent actions (oldest first)\n${lines.join('\n')}`;
  const furnace = 'Turn 72 [hunt and cook] FAILED in 0.0s → SkillError: No furnace within 32 blocks or in inventory, and crafting one needs 8 cobblestone (have 0). Mine stone first | inventory: no change';
  const cut = 'Turn 73 [craft furnace] INTERRUPTED after 2.1s → Interrupted by reflex: zombie 7 blocks away | inventory: +1 dirt';
  assert.equal(failureBeforeInterruption(recent([furnace, cut])).slice(0, 40), 'SkillError: No furnace within 32 blocks ');
  assert.equal(code(recent([furnace, cut])), 'return await makeFurnace();');
  // Two interruptions in a row: still on it.
  const cut2 = 'Turn 74 [craft furnace] INTERRUPTED after 1.0s → Interrupted by reflex: creeper nearby | inventory: no change';
  assert.equal(code(recent([furnace, cut, cut2])), 'return await makeFurnace();');
  // The last action went through, or nothing failed before the interruption: nothing to go on with.
  assert.equal(failureBeforeInterruption(recent([furnace, 'Turn 73 [craft furnace] OK in 40.0s → furnaces: 1 | inventory: +1 furnace'])), '');
  assert.equal(failureBeforeInterruption(recent(['Turn 71 [hunt and cook] OK in 9.9s → Killed chicken | inventory: +1 chicken', cut])), '');
  // A night slept through in between (recording 53): still short of wood, so logs next.
  const sticks = 'Turn 36 [bow and arrows] FAILED in 0.0s → SkillError: Missing ingredients for 4 stick: 2 more planks (any type) (need 2, have 0) | inventory: no change';
  const slept = "Turn 37 [sleep] OK in 8.9s → slept in the bed at (4499973, 69, 500047); it is day now. | inventory: no change";
  assert.match(failureBeforeInterruption(recent([sticks, slept])), /^SkillError: Missing ingredients for 4 stick/);
  assert.equal(code(recent([sticks, slept])), "return await mineBlock('log', 3);");
});

test('scripted: short of wood deep down, climb before going for a log', () => {
  const failure = 'SkillError: Missing ingredients for 4 stick: 2 more planks (any type) (need 2, have 0)';
  const inventory = 'stone_pickaxe x1, iron_ingot x3, cobblestone x20';
  assert.equal(code(prompt({ tick: 6000, y: 35, failure, inventory })), 'return await climbUp(64);');
  assert.equal(code(prompt({ tick: 6000, y: 35, inventory, failure: 'SkillError: Could not mine any log: Reaching oak_log at (1, 63, 2) took longer than 30s' })), 'return await climbUp(64);');
  assert.equal(code(prompt({ tick: 6000, y: 70, failure, inventory })), "return await mineBlock('log', 3);");
  // Not in the Nether, where there is no surface to climb to.
  assert.notEqual(code(prompt({ tick: 6000, y: 35, failure, inventory, dim: 'the_nether' })), 'return await climbUp(64);');
});

test('scripted: nowhere to dig in lately, work on through the night', () => {
  const lines = [
    'Turn 33 [wait out the night] FAILED in 0.0s → SkillError: No spot to dig in within 5 blocks of (109, 60, -6): stone takes too long to dig by hand. | inventory: no change',
    'Turn 34 [find stone] OK in 25.0s → Explored north: moved 1 blocks | inventory: no change',
  ];
  const p = `${prompt({ tick: 15000, inventory: 'dirt x3' })}\n# Recent actions (oldest first)\n${lines.join('\n')}`;
  assert.notEqual(code(p), 'return await waitOutNight();');
  assert.equal(code(`${prompt({ tick: 15000, inventory: 'dirt x3' })}\n# Recent actions (oldest first)\n${lines[1]}`), 'return await waitOutNight();');
});

test('scripted: no pickaxe and a plank short for one: cut a log, not the same craft again', () => {
  const failure =
    'SkillError: This recipe needs a crafting table and 3 planks, and there is no table nearby: 6 planks make the table (4) but leave too few for the recipe. Need 1 more planks: mine a log first.';
  const p = prompt({ tick: 6000, y: 132, failure, inventory: 'oak_planks x6, stick x4, dirt x2' }).replace('[milestone:iron_pickaxe]', '[milestone:stone_pickaxe]');
  assert.equal(code(p), "return await mineBlock('log', 3);");
  // Without that failure, no pickaxe: remake it.
  const fresh = prompt({ tick: 6000, y: 132, inventory: 'oak_planks x6, stick x4, dirt x2' }).replace('[milestone:iron_pickaxe]', '[milestone:stone_pickaxe]');
  assert.notEqual(code(fresh), "return await mineBlock('log', 3);");
});

test('"under rock" in a mountain, not in a hole dug to wait out the night', async () => {
  const { underRock } = await import('../../src/bot/observe.js');
  // Ground at y 63; a roof of `roof` solid blocks from y 66 up; sky light 0 at the head when roofed.
  const botWith = (roof: number) => ({
    blockAt: (p: Vec3) => {
      const solid = p.y <= 63 || (p.y >= 66 && p.y < 66 + roof);
      return { name: solid ? 'stone' : 'air', boundingBox: solid ? 'block' : 'empty', position: p, skyLight: roof ? 0 : 15 };
    },
  }) as never;
  const at = new Vec3(0.5, 64, 0.5);
  assert.equal(underRock(botWith(40), at), true, 'deep in rock');
  assert.equal(underRock(botWith(1), at), false, 'a hole with a one-block roof');
  assert.equal(underRock(botWith(0), at), false, 'open sky');
});

test('"under rock" at the foot of a shaft dug straight down from the open sky (recording 89)', async () => {
  const observe = await import('../../src/bot/observe.js');
  const base = await import('../../src/skills/base.js');
  // Rock up to y `top` all round; the shaft (x 0, z 0) open from y 16 up, or a ravine one wide along z.
  const world = (top: number, open: (x: number, z: number) => boolean) => ({
    entity: { position: new Vec3(0.5, 16, 0.5) },
    blockAt: (p: Vec3) => {
      const x = Math.floor(p.x), z = Math.floor(p.z);
      const solid = p.y < 16 || (p.y <= top && !open(x, z));
      return { name: solid ? 'stone' : 'air', boundingBox: solid ? 'block' : 'empty', position: p, skyLight: solid ? 0 : 15 };
    },
  }) as never;
  const shaft = world(102, (x, z) => x === 0 && z === 0);
  const hole = world(17, (x, z) => x === 0 && z === 0);
  const ravine = world(102, (x) => x === 0);
  const at = new Vec3(0.5, 16, 0.5);
  assert.equal(observe.underRock(shaft, at), true, 'prompt: a shaft 86 deep');
  assert.equal(base.underRock(shaft), true, 'skills: a shaft 86 deep');
  assert.equal(base.underRock(shaft, 1), true, 'skills: a shaft 86 deep, any rock over');
  assert.equal(observe.underRock(hole, at), false, 'prompt: a hole two deep');
  assert.equal(base.underRock(hole), false, 'skills: a hole two deep');
  assert.equal(observe.underRock(ravine, at), false, 'prompt: a ravine one wide');
  assert.equal(base.underRock(ravine), false, 'skills: a ravine one wide');
});

test('scripted: a bow with feathers and flint carried crafts the arrows first, whatever the stage', () => {
  const at = (m: string, inv: string, failure?: string) =>
    code(prompt({ tick: 6000, armour: 'iron_chestplate,iron_leggings,iron_boots', inventory: inv, failure, dim: m === 'blaze_rods' ? 'the_nether' : 'overworld' }).replace('[milestone:iron_pickaxe]', `[milestone:${m}]`));
  const kit = 'iron_sword x1, iron_pickaxe x1, cooked_beef x30, crafting_table x1, oak_planks x3';
  // Recording 44: a bow, 2 arrows, 2 feathers and 8 flint into the Nether.
  const c = at('blaze_rods', `${kit}, bow x1, arrow x2, feather x2, flint x8`);
  assert.match(c, /craftItem\('arrow'/);
  assert.match(c, /Math\.min\(countItem\('feather'\), countItem\('flint'\), 2\)/);
  assert.match(at('enter_nether', `${kit}, bow x1, feather x5, flint x3`), /craftItem\('arrow'/);
  // No bow, no feathers, a full stack, or a failure to see to first: not this.
  assert.doesNotMatch(at('blaze_rods', `${kit}, feather x2, flint x8`), /craftItem\('arrow'/);
  assert.doesNotMatch(at('blaze_rods', `${kit}, bow x1, flint x8`), /craftItem\('arrow'/);
  assert.doesNotMatch(at('blaze_rods', `${kit}, bow x1, arrow x64, feather x2, flint x8`), /craftItem\('arrow'/);
  assert.doesNotMatch(at('blaze_rods', `${kit}, bow x1, feather x2, flint x8`, 'Something went wrong'), /craftItem\('arrow'/);
});

test('scripted: string for a bow and no bow carried crafts the bow, whatever the stage (recording 75)', () => {
  const at = (m: string, inv: string, failure?: string, since?: string) =>
    code(prompt({ tick: 6000, y: 70, armour: 'iron_chestplate,iron_leggings,iron_boots', inventory: inv, failure, since, dim: m === 'blaze_rods' ? 'the_nether' : 'overworld' }).replace('[milestone:iron_pickaxe]', `[milestone:${m}]`));
  const kit = 'iron_sword x1, diamond_pickaxe x1, cooked_beef x30, crafting_table x1, oak_planks x3';
  // Recording 75: 17 string, 26 arrows and 41 snowballs at the obsidian stage, no bow.
  const c = at('obsidian', `${kit}, string x17, arrow x26, snowball x41, stick x4`);
  assert.match(c, /craftItem\('bow', 1\)/);
  assert.match(at('blaze_rods', `${kit}, string x3, arrow x8`), /craftItem\('bow', 1\)/);
  // A bow already, too little string, nothing for sticks or a table, early on, or a failure first: not this.
  assert.doesNotMatch(at('obsidian', `${kit}, bow x1, string x17, arrow x26`), /craftItem\('bow'/);
  assert.doesNotMatch(at('obsidian', `${kit}, string x2, arrow x26`), /craftItem\('bow'/);
  assert.doesNotMatch(at('obsidian', 'iron_sword x1, diamond_pickaxe x1, cooked_beef x30, string x17'), /craftItem\('bow'/);
  assert.doesNotMatch(at('weapon', `${kit}, string x17`), /craftItem\('bow'/);
  assert.doesNotMatch(at('obsidian', `${kit}, string x17`, 'Something went wrong'), /craftItem\('bow'/);
});

test('scripted: told to try explore() at a stage with no rule for it, it explores (recording 45, the food stage)', () => {
  const failure = 'SkillError: No stone within 48 blocks that the bot could reach (64 more deep under water, too far down to dive for). Try explore() first. | no change';
  const food = (p: string) => p.replace('[milestone:iron_pickaxe]', '[milestone:food]');
  assert.equal(code(food(prompt({ tick: 6000, failure, inventory: 'oak_planks x4, dirt x3' }))), "return await explore('random', 48);");
  // Down a mine it is not sent up and away by this rule.
  assert.notEqual(code(food(prompt({ tick: 6000, failure, y: 20, inventory: 'oak_planks x4, dirt x3' }))), "return await explore('random', 48);");
  // Nor with no such failure.
  assert.notEqual(code(food(prompt({ tick: 6000, inventory: 'oak_planks x4, dirt x3' }))), "return await explore('random', 48);");
});


test('scripted: badly hurt at night, hide and heal before going back for dropped items', () => {
  const dropped =
    '# Items you dropped when you died\n- At (-1500349, 64, -899626), 68 blocks away: about 3 min before they despawn (they age only while you are within about 128 blocks of them). recoverItems() walks back for them.';
  const p = (o: { hp: number; food?: number; tick?: number; inventory?: string; dim?: string; failure?: string; since?: string }) =>
    prompt({ tick: o.tick ?? 18000, inventory: o.inventory ?? 'dirt x9', dim: o.dim, failure: o.failure, since: o.since })
      .replace('Health: 20/20  Food: 20/20', `Health: ${o.hp}/20  Food: ${o.food ?? 20}/20`)
      .replace('# Observation', `${dropped}\n\n# Observation`);
  const hide = 'return await hideAndHeal(14);';
  assert.equal(code(p({ hp: 7 })), hide);
  assert.equal(code(p({ hp: 1 })), hide);
  // Healthy enough: back for the items as before.
  assert.equal(code(p({ hp: 11 })), 'return await recoverItems();');
  // By day: back for them as before.
  assert.equal(code(p({ hp: 7, tick: 6000 })), 'return await recoverItems();');
  // Not in the Nether (no night there).
  assert.notEqual(code(p({ hp: 7, dim: 'the_nether' })), hide);
  // Food under 18 and nothing to eat: hiding would not heal.
  assert.notEqual(code(p({ hp: 7, food: 15 })), hide);
  assert.equal(code(p({ hp: 7, food: 15, inventory: 'dirt x9, cooked_beef x2' })), hide);
  assert.equal(code(p({ hp: 7, food: 15, inventory: 'dirt x9, rotten_flesh x3' })), hide);
  // The last try found nowhere to dig in, or the hole did not hold: not again at once.
  assert.notEqual(code(p({ hp: 7, failure: 'SkillError: No spot to dig in within 5 blocks of (1, 2, 3): liquid next to the hole.' })), hide);
  assert.notEqual(code(p({ hp: 7, since: '- Hid in a covered hole near (1, 64, 3) to heal (0.7 min; it could not dig in there); health 7 → 8/20.' })), hide);
});

test('scripted: badly hurt at night with nothing to eat, wait for morning in a hole before going up for food (recording 76)', () => {
  const p = (o: { hp: number; food?: number; tick?: number; inventory?: string; failure?: string }) =>
    prompt({ tick: o.tick ?? 19973, y: 23, rock: true, inventory: o.inventory ?? 'cobblestone x55, raw_copper x14', failure: o.failure })
      .replace('[milestone:iron_pickaxe]', '[milestone:food]')
      .replace('Health: 20/20  Food: 20/20', `Health: ${o.hp}/20  Food: ${o.food ?? 13}/20`);
  const sub = (q: string) => JSON.parse(demoScript(req(q), 0)).subgoal as string;
  assert.equal(code(p({ hp: 1.2 })), 'return await waitOutNight();');
  assert.equal(code(p({ hp: 8 })), 'return await waitOutNight();');
  // Something to eat: hide and heal instead, as before.
  assert.equal(code(p({ hp: 1.2, inventory: 'cobblestone x55, cooked_beef x2' })), 'return await hideAndHeal(14);');
  // By day, or healthy enough: up for food as before.
  assert.equal(sub(p({ hp: 1.2, tick: 2000 })), 'up for food');
  assert.equal(sub(p({ hp: 12 })), 'up for food');
  // The last try found nowhere to dig in: not again at once.
  assert.notEqual(code(p({ hp: 1.2, failure: 'SkillError: No spot to dig in within 5 blocks of (1, 2, 3): liquid next to the hole.' })), 'return await waitOutNight();');
});

test('scripted: badly hurt in the Nether with nothing to eat, back for food before the items (recording 75, 155:18)', () => {
  const dropped =
    '# Items you dropped when you died\n- At (-576, 55, 67), 83 blocks away: about 4 min before they despawn (they age only while you are within about 128 blocks of them). recoverItems() walks back for them.';
  const portal = '# Places you know (recall(name) gives {x, y, z, dimension})\n- nether portal (the_nether): (-33, 36, 88) in the Nether, 470 blocks away';
  const p = (o: { hp: number; food?: number; inventory?: string; dim?: string; portal?: boolean; since?: string }) =>
    prompt({ tick: 6000, inventory: o.inventory ?? 'stone_sword x1, stone_pickaxe x1, netherrack x90', dim: o.dim ?? 'the_nether', since: o.since })
      .replace('[milestone:iron_pickaxe]', '[milestone:blaze_rods]')
      .replace('Health: 20/20  Food: 20/20', `Health: ${o.hp}/20  Food: ${o.food ?? 16}/20`)
      .replace('# Observation', `${dropped}\n\n${o.portal === false ? '' : `${portal}\n\n`}# Observation`);
  const sub = (q: string) => JSON.parse(demoScript(req(q), 0)).subgoal as string;
  assert.equal(sub(p({ hp: 5 })), 'back for food');
  assert.equal(sub(p({ hp: 5, since: '- recoverItems() walks back for the items.' })), 'back for food');
  // Healthy enough, something to eat, or full enough to heal: back for the items as before.
  assert.equal(sub(p({ hp: 12 })), 'recover items');
  assert.equal(sub(p({ hp: 5, inventory: 'stone_sword x1, cooked_beef x2' })), 'recover items');
  assert.equal(sub(p({ hp: 5, inventory: 'stone_sword x1, rotten_flesh x2' })), 'recover items');
  assert.equal(sub(p({ hp: 5, food: 18 })), 'recover items');
  // No portal known this side: nowhere to go back to.
  assert.equal(sub(p({ hp: 5, portal: false })), 'recover items');
});

test('hideAndHeal: asks the loop to rest until healed; refuses when healthy, with no food, or nowhere to dig', async () => {
  const hurt = flatBot(15000);
  (hurt.bot as unknown as { health: number; food: number }).health = 6;
  (hurt.bot as unknown as { health: number; food: number }).food = 20;
  const asked: number[] = [];
  const ctx = (b: ReturnType<typeof flatBot>, rest = true): SkillContext => ({
    ...ctxFor(b.bot, b.mcData),
    restUntilHealed: rest ? (h: number) => asked.push(h) : undefined,
  });
  assert.match(await hideAndHeal(ctx(hurt)), /Hiding to heal \(health 6\/20, food 20\/20\).*covered hole here.*back to 14/);
  assert.deepEqual(asked, [14]);
  // By day too.
  const dayHurt = flatBot(3000);
  Object.assign(dayHurt.bot, { health: 5, food: 19 });
  await hideAndHeal(ctx(dayHurt), 16);
  assert.deepEqual(asked, [14, 16]);
  // Healthy already.
  const fine = flatBot(15000);
  Object.assign(fine.bot, { health: 18, food: 20 });
  await assert.rejects(hideAndHeal(ctx(fine)), /no need to hide/);
  // Food under 18 and nothing to eat (only dirt): health would not come back.
  const hungry = flatBot(15000);
  Object.assign(hungry.bot, { health: 6, food: 12 });
  await assert.rejects(hideAndHeal(ctx(hungry)), /nothing to eat.*waitOutNight/);
  await assert.rejects(hideAndHeal(ctx(hurt, false)), /needs the agent loop/);
  // Floating platform: nowhere to dig.
  const platform = flatBot(15000);
  Object.assign(platform.bot, { health: 6, food: 20 });
  (platform.bot as unknown as { blockAt: (p: Vec3) => unknown }).blockAt = (p: Vec3) =>
    p.y === 63 ? { name: 'dirt', type: 1, boundingBox: 'block', diggable: true, position: p } : { name: 'air', type: 0, boundingBox: 'empty', position: p };
  await assert.rejects(hideAndHeal(ctx(platform)), /No spot to dig in within 5 blocks/);
  assert.deepEqual(asked, [14, 16]);
});

test('scripted: no bow and short of string with the portal next and the night near: up top for its spiders first', () => {
  const kit = 'iron_sword x1, iron_leggings x1, iron_boots x1, stone_pickaxe x1, cooked_beef x20, cobblestone x128, string x2';
  const go = (o: { m?: string; tick?: number; y?: number; rock?: boolean; inv?: string; dim?: string; recent?: string } = {}) => {
    const p = prompt({ tick: o.tick ?? 9000, y: o.y ?? 70, rock: o.rock, dim: o.dim, armour: 'iron_chestplate', inventory: o.inv ?? kit }).replace(
      '[milestone:iron_pickaxe]',
      `[milestone:${o.m ?? 'blaze_rods'}]`,
    );
    return code(o.recent ? p.replace('# Observation', `# Recent actions\n${o.recent}\n\n# Observation`) : p);
  };
  // 2 string of 3 by day, the portal next: stay up for the night's spiders.
  assert.equal(go(), 'return await getString(3);');
  assert.equal(go({ m: 'enter_nether', tick: 4500 }), 'return await getString(3);');
  // Down its mine, or in the rock: up to the open sky first; not after such a climb failed.
  assert.equal(go({ y: 20 }), 'return await climbUp(300);');
  assert.equal(go({ y: 64, rock: true }), 'return await climbUp(300);');
  const failedUp = 'Turn 9 [up before the night] FAILED in 40.0s → Stuck: lava overhead | inventory: no change';
  assert.notEqual(go({ y: 20, recent: failedUp }), 'return await climbUp(300);');
  // In the morning (a whole day's wait), with the bow or the string, or in the Nether: on as before.
  for (const o of [{ tick: 2000 }, { tick: 23500 }, { inv: `${kit}, bow x1, arrow x40` }, { inv: kit.replace('string x2', 'string x3') }, { dim: 'the_nether' }]) {
    const c = go(o);
    assert.notEqual(c, 'return await getString(3);', JSON.stringify(o));
    assert.notEqual(c, 'return await climbUp(300);', JSON.stringify(o));
  }
  // Nor after a night's looks that found no spider.
  const none = 'Turn 9 [spiders for string] OK in 31.0s → String: 2/3 (killed 0 spiders, cut 0 cobwebs); no spiders or cobwebs in sight | inventory: no change';
  assert.notEqual(go({ recent: none }), 'return await getString(3);');
  // Other milestones before the portal are work enough by day.
  assert.notEqual(go({ m: 'obsidian' }), 'return await getString(3);');
});
