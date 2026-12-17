import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { bucketCell, deadPortalFrame, digSafety, findMould, pourAim } from '../../src/skills/progression.js';
import { demoScript, fuelCarried, rawMeatCarried } from '../../src/llm/scripted.js';
import type { LLMRequest } from '../../src/llm/types.js';

const OBSIDIAN = 1;

/** A world of named blocks: the given cells, stone up to y 63, air above. */
function world(cells: Map<string, string>) {
  const key = (p: Vec3) => `${p.x},${p.y},${p.z}`;
  const name = (p: Vec3) => cells.get(key(p)) ?? (p.y <= 63 ? 'stone' : 'air');
  const blockAt = (p: Vec3) => {
    const n = name(p);
    return { name: n, position: p, boundingBox: n === 'air' || n === 'nether_portal' || n === 'fire' ? 'empty' : 'block' };
  };
  const findBlocks = (o: { matching: number; maxDistance: number; point?: Vec3 }) =>
    [...cells.entries()]
      .filter(([, n]) => n === 'obsidian' && o.matching === OBSIDIAN)
      .map(([k]) => new Vec3(...(k.split(',').map(Number) as [number, number, number])))
      .filter((p) => !o.point || p.distanceTo(o.point) <= o.maxDistance);
  return { blockAt, findBlocks } as unknown as Pick<Bot, 'blockAt' | 'findBlocks'> & Bot;
}

/** A 2-wide, 3-high portal frame along x, inside from (10, 65, 20); `lit` fills the inside. */
function portal(lit: boolean): Map<string, string> {
  const cells = new Map<string, string>();
  for (const x of [10, 11]) {
    cells.set(`${x},64,20`, 'obsidian');
    cells.set(`${x},68,20`, 'obsidian');
    for (const y of [65, 66, 67]) cells.set(`${x},${y},20`, lit ? 'nether_portal' : 'air');
  }
  for (const y of [65, 66, 67]) {
    cells.set(`9,${y},20`, 'obsidian');
    cells.set(`12,${y},20`, 'obsidian');
  }
  return cells;
}

test("dig safety: a lit portal's frame is not dug (recording 47 tunnelled out through its own)", () => {
  const bot = world(portal(true));
  assert.equal(digSafety(bot, new Vec3(12, 66, 20)).ok, false);
  assert.match(digSafety(bot, new Vec3(12, 66, 20)).why ?? '', /frame of a lit nether portal/);
  assert.equal(digSafety(bot, new Vec3(10, 64, 20)).ok, false);
  // Obsidian with no portal beside it (a dead frame, or a block cast for one) may be dug.
  assert.equal(digSafety(world(portal(false)), new Vec3(12, 66, 20)).ok, true);
  // Nor rock beside a portal that is not its frame (the corner is out of touch with the portal).
  assert.equal(digSafety(bot, new Vec3(13, 66, 20)).ok, true);
});

test('dead portal frame: found whole, or a block or two short, and not when lit', () => {
  const near = new Vec3(11, 65, 22);
  const whole = deadPortalFrame(world(portal(false)), OBSIDIAN, near);
  assert.ok(whole);
  assert.equal(whole.missing.length, 0);
  assert.deepEqual(whole.inside[0], new Vec3(10, 65, 20));
  assert.equal(whole.frame.length, 10);
  assert.equal(whole.inside.length, 6);
  assert.equal(whole.light.y, 64);

  // Recording 47: one side block dug out (the bot carried it off).
  const dug = portal(false);
  dug.set('12,66,20', 'air');
  const short = deadPortalFrame(world(dug), OBSIDIAN, near);
  assert.ok(short);
  assert.deepEqual(short.missing, [new Vec3(12, 66, 20)]);
  // With none carried to put back (maxMissing 0): none.
  assert.equal(deadPortalFrame(world(dug), OBSIDIAN, near, 12, 0), undefined);
  // The bottom block it would light from gone: lit from the other one.
  const bottom = portal(false);
  bottom.set('10,64,20', 'air');
  assert.deepEqual(deadPortalFrame(world(bottom), OBSIDIAN, near)?.light, new Vec3(11, 64, 20));

  // Three short is no frame.
  const wrecked = portal(false);
  for (const k of ['12,65,20', '12,66,20', '12,67,20']) wrecked.set(k, 'air');
  assert.equal(deadPortalFrame(world(wrecked), OBSIDIAN, near), undefined);
  // Something in the way inside: no.
  const blocked = portal(false);
  blocked.set('10,66,20', 'netherrack');
  assert.equal(deadPortalFrame(world(blocked), OBSIDIAN, near), undefined);
  // Lit: not dead.
  assert.equal(deadPortalFrame(world(portal(true)), OBSIDIAN, near), undefined);
  // Fire left inside by the flint and steel counts as empty.
  const fire = portal(false);
  fire.set('10,65,20', 'fire');
  assert.ok(deadPortalFrame(world(fire), OBSIDIAN, near));
  // Out of range.
  assert.equal(deadPortalFrame(world(portal(false)), OBSIDIAN, new Vec3(60, 65, 20), 12), undefined);
});

test('dead portal frame: gravel or sand fallen in is dug out, not a reason to look elsewhere (recording 82)', () => {
  const near = new Vec3(11, 65, 22);
  // Recording 82: the frame built 55 blocks down, two gravel on the inside's bottom.
  const fell = portal(false);
  fell.set('10,65,20', 'gravel');
  fell.set('11,65,20', 'gravel');
  const f = deadPortalFrame(world(fell), OBSIDIAN, near);
  assert.ok(f);
  assert.equal(f.missing.length, 0);
  assert.deepEqual(f.fallen, [new Vec3(10, 65, 20), new Vec3(11, 65, 20)]);
  const sand = portal(false);
  sand.set('11,66,20', 'sand');
  assert.deepEqual(deadPortalFrame(world(sand), OBSIDIAN, near)?.fallen, [new Vec3(11, 66, 20)]);
  // An empty frame has nothing to dig.
  assert.deepEqual(deadPortalFrame(world(portal(false)), OBSIDIAN, near)?.fallen, []);
  // Gravel filling most of a ring of obsidian is no frame of the bot's.
  const full = portal(false);
  for (const k of ['10,65,20', '11,65,20', '10,66,20', '11,66,20']) full.set(k, 'gravel');
  assert.equal(deadPortalFrame(world(full), OBSIDIAN, near), undefined);
});

const req = (prompt: string): LLMRequest => ({ system: '', prompt, purpose: 'plan' });

function netherPrompt(o: { rethink?: string; health?: number; extra?: string }): string {
  return [
    '[milestone:blaze_rods]',
    o.rethink ? `# Rethink required\nYour last 3 attempts at "${o.rethink}" did not get anywhere.\n` : '',
    '# Observation',
    'Position: x=262537.5 y=37.9 z=-412475.5 (the_nether, standing on soul_sand)',
    `Health: ${o.health ?? 12}/20  Food: 15/20  Saturation: 0`,
    'Time: day (0/24000)',
    'Equipped: hand=diamond_pickaxe, offhand=shield, armor=golden_helmet iron_chestplate iron_leggings iron_boots',
    `Inventory (3 empty slots): cobblestone x72, netherrack x64, obsidian x2, flint_and_steel x1, iron_sword x1, diamond_pickaxe x1${o.extra ?? ''}`,
    '',
    '# Memory',
    '- nether portal (overworld): (2100395, 12, -3299708)',
    '- nether portal (the_nether): (262539, 38, -412474)',
    '',
  ].join('\n');
}

test('scripted: in the Nether, "(overworld" in the memory does not make it the Overworld (recording 47)', () => {
  const plan = (p: string) => JSON.parse(demoScript(req(p), 0)) as { subgoal: string; code: string };
  // Back for food: once at the portal, enterPortal (which lights it again if it went out), not travelTo again.
  const back = plan(netherPrompt({}));
  assert.equal(back.subgoal, 'back for food');
  assert.match(back.code, /distanceTo\(p\) > 6 \? await travelTo\(p\.x, p\.y, p\.z\) : await enterPortal\(\)/);
  // Asked to rethink it: not "climb to the surface" (an Overworld way out of a mine).
  const rethink = plan(netherPrompt({ rethink: 'back for food' }));
  assert.notEqual(rethink.subgoal, 'climb to the surface');
  assert.doesNotMatch(rethink.code, /climbUp/);
});

test('scripted: out of cooked food in the Nether with raw meat, a furnace and coal: cook it there (recording 47)', () => {
  const plan = (p: string) => JSON.parse(demoScript(req(p), 0)) as { subgoal: string; code: string };
  // Recording 47 carried 11 raw chicken, a furnace and 7 coal back to the portal.
  const cook = plan(netherPrompt({ extra: ', chicken x11, furnace x1, coal x7' }));
  assert.equal(cook.subgoal, 'cook what I carry');
  assert.match(cook.code, /smeltItem\('chicken', 'auto', 4\)/);
  // Beef before chicken, a batch of 3 or more before 2 (4 cooked chicken fill 24, 2 steaks 16); no
  // more than there is. Raw beef counts as food, but not as cooked food.
  assert.match(plan(netherPrompt({ extra: ', chicken x11, beef x3, furnace x1, oak_planks x6' })).code, /smeltItem\('beef', 'auto', 3\)/);
  assert.match(plan(netherPrompt({ extra: ', chicken x11, beef x2, furnace x1, oak_planks x6' })).code, /smeltItem\('chicken', 'auto', 4\)/);
  assert.match(plan(netherPrompt({ extra: ', chicken x1, beef x2, furnace x1, oak_planks x6' })).code, /smeltItem\('beef', 'auto', 2\)/);
  // Enough cooked food already (12 points): no cooking.
  assert.notEqual(plan(netherPrompt({ extra: ', chicken x11, cooked_mutton x2, furnace x1, coal x7' })).subgoal, 'cook what I carry');
  // No furnace, or nothing to burn but blaze rods: back through the portal as before.
  assert.equal(plan(netherPrompt({ extra: ', chicken x11, coal x7' })).subgoal, 'back for food');
  assert.equal(plan(netherPrompt({ extra: ', chicken x11, furnace x1, blaze_rod x3' })).subgoal, 'back for food');
  // Cooking failed lately: back for food.
  const failed = netherPrompt({ extra: ', chicken x11, furnace x1, coal x7' }).replace(
    '# Observation',
    '# Recent actions (oldest first)\nTurn 40 [cook what I carry] FAILED: No furnace\n\n# Observation',
  );
  assert.equal(plan(failed).subgoal, 'back for food');
  // The helpers.
  assert.deepEqual(rawMeatCarried('cooked_chicken x2, chicken x3'), { name: 'chicken', count: 3 });
  assert.equal(rawMeatCarried('cooked_beef x2, rotten_flesh x4'), undefined);
  // A batch of the less filling kind before too few of the more filling one (recording 87).
  assert.deepEqual(rawMeatCarried('chicken x4, cooked_beef x3, mutton x2'), { name: 'chicken', count: 4 });
  assert.deepEqual(rawMeatCarried('chicken x13, mutton x3'), { name: 'mutton', count: 3 });
  assert.deepEqual(rawMeatCarried('chicken x1, mutton x2'), { name: 'mutton', count: 2 });
  assert.equal(fuelCarried('blaze_rod x2, charcoal x1'), true);
  assert.equal(fuelCarried('blaze_rod x2, stick x3'), false);
  assert.equal(fuelCarried('crimson_stem x4'), true);
});

test('findMould: no cup under gravel or sand, which falls into it once the rock under it is dug', () => {
  // A one-block pocket in the rock at y 60, a wall on all four sides: four places for a cup.
  const pocket = (extra: Array<[string, string]>) => {
    const cells = new Map<string, string>([['0,60,0', 'air'], ['0,61,0', 'air'], ...extra]);
    return Object.assign(world(cells), { entity: { position: new Vec3(0.5, 60, 0.5) } }) as unknown as Bot;
  };
  assert.ok(findMould(pocket([])));
  // Gravel or sand two over the notch on three sides (recording 48's cup filled with gravel between
  // the lava and the water): the fourth side.
  const three: Array<[string, string]> = [['1,62,0', 'gravel'], ['-1,62,0', 'sand'], ['0,62,1', 'gravel']];
  assert.deepEqual(findMould(pocket(three))?.notch, new Vec3(0, 60, -1));
  // Gravel just over the notch with rock above it is dug out with the notch, nothing falls after it.
  assert.deepEqual(findMould(pocket([...three, ['0,61,-1', 'gravel']]))?.notch, new Vec3(0, 60, -1));
  // Over all four: no cup here.
  assert.equal(findMould(pocket([...three, ['0,62,-1', 'red_sand']])), undefined);
});

test('bucketCell / pourAim: recording 50 poured lava at its own feet, aiming mid-fall into its stand', () => {
  // The mould as recording 50 had it: the bot stands at S, the notch N beside it at feet level, the
  // cup C under the notch, and rock everywhere else but the cells above S and N and the way in.
  const open = new Set(['0,10,0', '0,11,0', '1,10,0', '1,11,0', '1,9,0', '1,11,1', '0,11,1', '0,12,1', '1,12,1']);
  const solid = (p: Vec3) => !open.has(`${p.x},${p.y},${p.z}`);
  const S = new Vec3(0, 10, 0);
  const C = new Vec3(1, 9, 0);
  const floor = C.offset(0.5, 0.05, 0.5);
  const landed = S.offset(0.5, 1.62, 0.5);
  assert.ok(bucketCell(solid, landed, floor.minus(landed))?.equals(C), 'from the middle of the stand, the floor of the cup takes it');
  // The look worked out from the eye 0.9 blocks up, in the air, followed from the eye on the ground.
  const inAir = landed.offset(0, 0.9, 0);
  assert.ok(bucketCell(solid, landed, floor.minus(inAir))?.equals(S), 'the old way: into the stand, at the bot\'s feet');
  const aim = pourAim(solid, landed, C);
  assert.ok(aim, 'a line into the cup from the middle of the stand');
  assert.ok(bucketCell(solid, landed, aim!.minus(landed))?.equals(C));
  assert.ok(bucketCell(solid, landed.offset(0, -0.35, 0), aim!.minus(landed.offset(0, -0.35, 0)))?.equals(C), 'crouched too');
  // From the way in, a block up and across, no line pours it there and nowhere else: no aim at all.
  const above = new Vec3(1, 11, 1).offset(0.5, 1.62, 0.5);
  const from = pourAim(solid, above, C);
  if (from) assert.ok(bucketCell(solid, above, from.minus(above))?.equals(C));
  // Nothing in reach: no cell.
  assert.equal(bucketCell(() => false, landed, new Vec3(0, -1, 0)), undefined);
});

test('scripted: the arrows made again from the Nether: back through the portal for them (recording 75)', () => {
  const plan = (p: string) => JSON.parse(demoScript(req(p), 0)) as { subgoal: string; code: string };
  const out = netherPrompt({ health: 20, extra: ', bow x1, cooked_beef x12' }).replace('[milestone:blaze_rods]', '[milestone:bow_arrows]');
  const back = plan(out);
  assert.equal(back.subgoal, 'back for arrows');
  assert.match(back.code, /recall\('nether portal \(the_nether\)'\)/);
  assert.doesNotMatch(back.code, /getString|makeArrows/, 'nothing of the Overworld\'s work over here');
  // Over there, the usual work (here a climb to the surface first, for the chickens).
  const over = plan(out.replace('(the_nether, standing on soul_sand)', '(overworld, standing on stone)'));
  assert.notEqual(over.subgoal, 'back for arrows');
});

test('scripted: in the Nether with no weapon and no armour: back through the portal to re-arm (recording 50)', () => {
  const plan = (p: string) => JSON.parse(demoScript(req(p), 0)) as { subgoal: string; code: string };
  // Recording 50's bot after the piglin brute: a crafting table in hand, nothing worn.
  const bare = netherPrompt({ health: 20 })
    .replace(/Equipped: [^\n]*/, 'Equipped: hand=crafting_table, offhand=empty, armor=none')
    .replace(/Inventory [^\n]*/, 'Inventory (21 empty slots): netherrack x316, cobbled_deepslate x48, cobblestone x34, cooked_beef x6, oak_log x2, crafting_table x1');
  const back = plan(bare);
  assert.equal(back.subgoal, 'back to re-arm');
  assert.match(back.code, /recall\('nether portal \(the_nether\)'\)/);
  // A sword, or one piece of armour, for any other stage: on with it.
  const pearls = bare.replace('[milestone:blaze_rods]', '[milestone:ender_pearls]');
  assert.notEqual(plan(pearls.replace('cobblestone x34', 'cobblestone x34, stone_sword x1')).subgoal, 'back to re-arm');
  assert.notEqual(plan(pearls.replace('armor=none', 'armor=golden_helmet')).subgoal, 'back to re-arm');
  assert.equal(plan(pearls).subgoal, 'back to re-arm', 'nothing at all: back, whatever the stage');
  // For the blazes, though, a sword or a gold helmet is not enough: a chestplate first (side run 2:
  // a stone sword and nothing worn, back off to the spawner where 12 blazes had killed it).
  const sword = plan(bare.replace('cobblestone x34', 'cobblestone x34, stone_sword x1'));
  assert.equal(sword.subgoal, 'back to re-arm');
  assert.match(sword.code, /recall\('nether portal \(the_nether\)'\)/);
  assert.equal(plan(bare.replace('armor=none', 'armor=golden_helmet')).subgoal, 'back to re-arm');
  assert.notEqual(plan(bare.replace('armor=none', 'armor=golden_helmet iron_chestplate').replace('cobblestone x34', 'cobblestone x34, stone_sword x1')).subgoal, 'back to re-arm');
  assert.notEqual(plan(bare.replace('cobblestone x34', 'cobblestone x34, stone_sword x1, iron_chestplate x1')).subgoal, 'back to re-arm', 'one carried counts: it is put on');
  // The way back failed lately: something else.
  const failed = bare.replace('# Observation', '# Recent actions (oldest first)\nTurn 40 [back to re-arm] FAILED: No path\n\n# Observation');
  assert.notEqual(plan(failed).subgoal, 'back to re-arm');
  // In the Overworld: not this rule.
  assert.notEqual(plan(bare.replace('(the_nether, standing on soul_sand)', '(overworld, standing on grass_block)')).subgoal, 'back to re-arm');
});

test('scripted: ender pearls in the Overworld deep down: back to the Nether by night too (side run 9)', () => {
  const plan = (p: string) => JSON.parse(demoScript(req(p), 0)) as { subgoal: string; code: string };
  const over = netherPrompt({ health: 20 })
    .replace('[milestone:blaze_rods]', '[milestone:ender_pearls]')
    .replace('(the_nether, standing on soul_sand)', '(overworld, standing on deepslate)')
    .replace(/Equipped: [^\n]*/, 'Equipped: hand=iron_sword, offhand=shield, armor=iron_chestplate')
    // (Food enough for the trip: 48 points. With less it goes up for food first, as for the blaze rods.)
    .replace(/Inventory [^\n]*/, 'Inventory (20 empty slots): iron_sword x1, shield x1, cooked_mutton x8, cobbled_deepslate x60, blaze_rod x9');
  const p = plan(over);
  assert.equal(p.subgoal, 'ender pearls');
  // Day, or deep under the surface whatever the hour: through the portal to the warped forests.
  assert.match(p.code, /timeOfDay < 12500 \|\| bot\.entity\.position\.y < 40\)\) \{[^}]*enterPortal\(\)/);
  assert.match(p.code, /return await huntEndermen\(need\);/);
});

test('scripted: find lava goes elsewhere when every tunnel stops at the deep dark (recording 84)', async () => {
  const prompt = [
    '[milestone:obsidian]',
    '# Observation',
    'Position: x=-743.5 y=-54.0 z=621.5 (overworld, standing on deepslate)',
    'Health: 20/20  Food: 18/20  Saturation: 5',
    'Inventory (10 empty slots): bucket x1, cobblestone x40, obsidian x2, diamond_pickaxe x1',
    '',
    'LAST ACTION FAILED: No lava to fill the bucket with (no lava source within 64 blocks with air above it)',
    '',
  ].join('\n');
  const plan = JSON.parse(demoScript(req(prompt), 0)) as { subgoal: string; code: string };
  assert.equal(plan.subgoal, 'find lava');
  // The plan run against stand-in skills: each tunnel stopped at once by sculk, as in recording 84.
  const run = async (tunnelSays: (dir: string) => string) => {
    const calls: string[] = [];
    const tunnel = async (dir: string) => (calls.push(`tunnel ${dir}`), tunnelSays(dir));
    const explore = async (dir: string, n: number) => (calls.push(`explore ${dir} ${n}`), 'Explored 48 blocks');
    const digDown = async (y: number) => (calls.push(`digDown ${y}`), `Already at y -54 (target ${y})`);
    const bot = { entity: { position: { y: -54 } } };
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...a: string[]) => (...v: unknown[]) => Promise<string>;
    const result = await new AsyncFunction('bot', 'tunnel', 'explore', 'digDown', plan.code)(bot, tunnel, explore, digDown);
    return { calls, result };
  };
  const sculk = "Tunnelled 0 blocks (stopped: the deep dark's sculk at (-749, -50, 627); a warden comes when it shrieks)";
  const stopped = await run(() => sculk);
  assert.equal(stopped.calls.filter((c) => c.startsWith('tunnel')).length, 5);
  assert.equal(stopped.calls.at(-1), 'explore random 48');
  // Stopped by sculk at first, then a tunnel that goes on: no explore.
  const onward = await run((dir) => (dir === 'ahead' ? sculk : 'Tunnelled 24 blocks'));
  assert.deepEqual(onward.calls.length, 2);
  assert.ok(!onward.calls.some((c) => c.startsWith('explore')));
  // Stopped by something else (a wall of lava, say): no explore either.
  const other = await run(() => 'Tunnelled 0 blocks (stopped: lava next to (1, 2, 3))');
  assert.ok(!other.calls.some((c) => c.startsWith('explore')));
});

test('scripted: no weapon left, with the makings of one: make it before going back for food (recording 87)', () => {
  const plan = (p: string) => JSON.parse(demoScript(req(p), 0)) as { subgoal: string; code: string };
  // Recording 87's iron sword wore out digging soul soil; it carried stone and wood, and its back-for-food
  // walks were cut short by skeletons for 50 minutes.
  const bare = (extra: string) => netherPrompt({ extra }).replace('iron_sword x1, ', '');
  const stone = plan(bare(', stick x3'));
  assert.equal(stone.subgoal, 'remake sword');
  assert.match(stone.code, /craftItem\('stone_sword', 1\)/);
  assert.match(stone.code, /equipBest\('weapon'\)/);
  // Two iron ingots and iron no longer wanted: an iron one.
  assert.match(plan(bare(', stick x3, iron_ingot x2')).code, /craftItem\('iron_sword', 1\)/);
  // Planks or logs for the stick do as well.
  assert.equal(plan(bare(', oak_planks x2')).subgoal, 'remake sword');
  // Nothing to make a stick from: back for food as before.
  assert.equal(plan(bare('')).subgoal, 'back for food');
  // A sword still carried: no new one.
  assert.equal(plan(netherPrompt({ extra: ', stick x3' })).subgoal, 'back for food');
  // No chestplate for the blazes either: back through the portal as before (for food first here),
  // the sword made over there.
  const unarmoured = bare(', stick x3').replace(/armor=[^\n]*/, 'armor=golden_helmet');
  assert.equal(plan(unarmoured).subgoal, 'back for food');
  assert.equal(plan(unarmoured.replace('Health: 12/20  Food: 15/20', 'Health: 20/20  Food: 20/20') + ', cooked_beef x20').subgoal, 'back to re-arm');
  // No pickaxe at all: that one first.
  assert.notEqual(plan(bare(', stick x3').replace(', diamond_pickaxe x1', '')).subgoal, 'remake sword');
  // Failed lately: not again straight away.
  const failed = bare(', stick x3') + '\n# Recent actions (oldest first)\nTurn 9 [remake sword] FAILED in 2.0s → Error: no crafting table | inventory: \n';
  assert.notEqual(plan(failed).subgoal, 'remake sword');
  // In the Overworld while iron is still wanted for armour: stone, the ingots kept.
  const home = bare(', stick x3, iron_ingot x4').replace('[milestone:blaze_rods]', '[milestone:iron_armor]').replace('(the_nether,', '(overworld,');
  assert.match(plan(home).code, /craftItem\('stone_sword', 1\)/);
  // Before the stone sword milestone the curriculum makes the first one.
  assert.notEqual(plan(home.replace('[milestone:iron_armor]', '[milestone:stone_pickaxe]')).subgoal, 'remake sword');
});
