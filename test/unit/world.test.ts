import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { WorldMemory } from '../../src/agent/world.js';
import { ProgressStore } from '../../src/goals/progress.js';
import { compass, triangulate } from '../../src/skills/advanced.js';
import { demoScript, WAY_BACK_FOOD, wayBackFood } from '../../src/llm/scripted.js';

const mcData = minecraftData('26.1');

function fakeBot(blocks: Record<string, Vec3[]> = {}) {
  const bot = new EventEmitter() as EventEmitter & Record<string, unknown>;
  bot._client = new EventEmitter();
  bot.game = { dimension: 'minecraft:overworld' };
  bot.entity = { position: new Vec3(100, 64, 200) };
  const byId = (id: number) => Object.entries(blocks).find(([name]) => mcData.blocksByName[name]?.id === id)?.[1] ?? [];
  bot.findBlock = ({ matching }: { matching: number }) => {
    const p = byId(matching)[0];
    return p ? { position: p } : null;
  };
  bot.findBlocks = ({ matching }: { matching: number }) => byId(matching);
  return bot;
}

function setup(blocks: Record<string, Vec3[]> = {}) {
  const bot = fakeBot(blocks);
  const progress = ProgressStore.open(mkdtempSync(path.join(tmpdir(), 'world-')), undefined, true);
  const notes: string[] = [];
  const world = new WorldMemory(bot as never, mcData, progress, { note: (t) => notes.push(t), event: () => {} }).start();
  return { bot, progress, notes, world };
}

const move = (bot: ReturnType<typeof fakeBot>, x: number, y: number, z: number) => {
  (bot.entity as { position: Vec3 }).position = new Vec3(x, y, z);
  bot.emit('move');
};

test('going through a nether portal saves both ends; dying in the Nether does not', () => {
  const { bot, progress, notes } = setup();
  move(bot, 10.5, 70, 20.5);
  bot.game = { dimension: 'minecraft:the_nether' };
  bot.emit('respawn');
  move(bot, 1.2, 40, 2.7);
  bot.emit('forcedMove');
  const places = progress.state.places;
  assert.deepEqual([places['nether portal (overworld)']?.x, places['nether portal (overworld)']?.z], [10, 20]);
  assert.deepEqual([places['nether portal (the_nether)']?.x, places['nether portal (the_nether)']?.y], [1, 40]);
  assert.match(notes.at(-1)!, /Went from the Overworld to the Nether/);

  // Death in the Nether: respawn in the Overworld is not a portal.
  bot.emit('death');
  bot.game = { dimension: 'minecraft:overworld' };
  bot.emit('respawn');
  assert.equal(Object.keys(places).length, 2);
});

test('leaving the End alive, or the credits, means the dragon is dead', () => {
  const a = setup();
  a.bot.game = { dimension: 'minecraft:the_end' };
  a.bot.emit('respawn');
  a.bot.emit('forcedMove');
  assert.equal(a.progress.state.flags.dragonKilled, undefined);
  a.bot.game = { dimension: 'minecraft:overworld' };
  a.bot.emit('respawn');
  assert.equal(a.progress.state.flags.dragonKilled, true);

  const b = setup();
  (b.bot._client as EventEmitter).emit('game_state_change', { reason: 'win_game', gameMode: 1 });
  assert.equal(b.progress.state.flags.dragonKilled, true);
});

test('the turn scan finds landmarks and the open exit portal', () => {
  const s = setup({ end_portal_frame: [new Vec3(500, 30, -700)] });
  s.world.scan();
  assert.equal(s.progress.state.places['stronghold portal room']?.x, 500);
  assert.match(s.notes[0]!, /stronghold/);
  s.world.scan();
  assert.equal(s.notes.length, 1, 'noted once');

  const end = setup({ end_portal: [new Vec3(40, 60, 40)] });
  end.bot.game = { dimension: 'minecraft:the_end' };
  end.world.scan();
  assert.equal(end.progress.state.flags.exitPortalOpen, undefined, 'the End portal blocks must be at the exit portal in the middle');
  const open = setup({ end_portal: [new Vec3(0, 61, -2)] });
  open.bot.game = { dimension: 'minecraft:the_end' };
  open.world.scan();
  assert.equal(open.progress.state.flags.dragonKilled, true);
});

test('remember, recall and forget notes and places; they show in the prompt', () => {
  const { bot, world, progress } = setup();
  move(bot, 5.5, 70, -3.5);
  assert.match(world.remember('base'), /saved place "base" at \(5, 70, -4\)/);
  world.remember('iron', { x: 30, y: 12, z: 40 });
  world.remember('plan', 'strip mine at y -58 going east');
  assert.deepEqual(world.recall('base'), { x: 5, y: 70, z: -4, dimension: 'overworld' });
  assert.equal(world.recall('plan'), 'strip mine at y -58 going east');
  const text = world.describe();
  assert.match(text, /# Places you know[^\n]*\n- base: \(5, 70, -4\) in the Overworld, here\n- iron: \(30, 12, 40\) in the Overworld, \d+ blocks away/);
  assert.match(text, /# Your notes\n- plan: strip mine at y -58 going east/);
  assert.equal(world.forget('plan'), 'forgot "plan"');
  assert.equal(world.forget('plan'), 'nothing saved under "plan"');
  assert.throws(() => world.remember(''), /key must be a non-empty string/);
  // They are part of the saved progress.
  assert.equal(progress.state.places.iron?.z, 40);
});

test('eye of ender throws: compass names and where two throws cross', () => {
  assert.equal(compass(0, -1), 'north');
  assert.equal(compass(1, 0), 'east');
  assert.equal(compass(0, 1), 'south');
  assert.equal(compass(-1, 0), 'west');
  assert.equal(compass(0.7, -0.7), 'north-east');
  // Stronghold at (1000, 500): thrown from (0, 0) and from (0, 1000).
  const norm = (x: number, z: number) => ({ dx: x / Math.hypot(x, z), dz: z / Math.hypot(x, z) });
  const a = { from: { x: 0, z: 0 }, ...norm(1000, 500) };
  const b = { from: { x: 0, z: 1000 }, ...norm(1000, -500) };
  assert.deepEqual(triangulate(a, b), { x: 1000, z: 500 });
  assert.equal(triangulate(a, { from: { x: 5, z: 5 }, ...norm(1000, 495) }), undefined, 'too close together');
  assert.equal(triangulate(a, { from: { x: 0, z: 300 }, ...norm(1000, 500) }), undefined, 'parallel');
});

test('the scripted provider sends a helper skill along with the skill that needs it', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const first = JSON.parse(demoScript(req('[milestone:iron_pickaxe]\n# Your learned skills\nNone yet.'), 0));
  assert.deepEqual(first.skills.map((s: { name: string }) => s.name), ['getIronIngots', 'makeIronPickaxe']);
  const later = JSON.parse(demoScript(req('[milestone:water_bucket]\n# Your learned skills (all 2)\n- getIronIngots(n) — ...\n- makeIronPickaxe() — ...'), 1));
  assert.deepEqual(later.skills.map((s: { name: string }) => s.name), ['makeWaterBucket']);
});

test('the scripted provider explores when the water in range could not be reached, rather than try it again', () => {
  // Recording 34 spent 8 turns a second apart on makeWaterBucket() failing at once with this.
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const failed = 'LAST ACTION FAILED: SkillError: The water within 48 blocks could not be reached; explore to find more';
  const r = JSON.parse(demoScript(req(`[milestone:water_bucket]\n${failed}\n# Your learned skills (all 2)\n- getIronIngots(n) — ...\n- makeWaterBucket() — ...`), 4));
  assert.match(r.code, /explore\(/);
});

test('the turn scan remembers water in plain sight, and the scripted provider goes back to it', async () => {
  // Recording 83's bot left the pool it had found, explored on, and in the mountains had no water
  // within 48 blocks turn after turn.
  const { markUnreachable } = await import('../../src/skills/helpers.js');
  const s = setup();
  let water = [new Vec3(110, 62, 200), new Vec3(111, 62, 200)];
  s.bot.findBlocks = ({ matching }: { matching: unknown }) => (typeof matching === 'function' ? water : []);
  s.bot.inventory = { items: () => [] };
  s.world.scan();
  assert.deepEqual([s.progress.state.places['water (overworld)']?.x, s.progress.state.places['water (overworld)']?.y], [110, 62]);
  // Not looked for again until the bot has moved 16 blocks; then a pool within 24 of the saved one
  // leaves it as it is, and one further off takes its place.
  water = [new Vec3(300, 62, 300)];
  s.world.scan();
  assert.equal(s.progress.state.places['water (overworld)']?.x, 110);
  move(s.bot, 130, 64, 200);
  water = [new Vec3(120, 62, 205)];
  s.world.scan();
  assert.equal(s.progress.state.places['water (overworld)']?.x, 110);
  move(s.bot, 160, 64, 200);
  water = [new Vec3(170, 62, 200)];
  markUnreachable(s.bot as never, new Vec3(170, 62, 200));
  s.world.scan();
  assert.equal(s.progress.state.places['water (overworld)']?.x, 110, 'water marked out of reach is not saved');
  move(s.bot, 190, 64, 200);
  water = [new Vec3(200, 62, 200)];
  s.bot.inventory = { items: () => [{ name: 'water_bucket' }] };
  s.world.scan();
  assert.equal(s.progress.state.places['water (overworld)']?.x, 110, 'no looking while a water bucket is carried');
  s.bot.inventory = { items: () => [] };
  move(s.bot, 220, 64, 200);
  s.world.scan();
  assert.equal(s.progress.state.places['water (overworld)']?.x, 200);
  assert.match(s.world.describe(), /water \(overworld\): \(200, 62, 200\)/);

  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const failed = 'LAST ACTION FAILED: SkillError: No water source block within 48 blocks: go back to water seen before ("water (overworld)" under Places you know), or explore';
  const skills = '# Your learned skills (all 2)\n- getIronIngots(n) — ...\n- makeWaterBucket() — ...';
  const back = JSON.parse(demoScript(req(`[milestone:water_bucket]\n${failed}\n${skills}`), 4));
  assert.match(back.code, /recall\('water \(overworld\)'\)/);
  assert.match(back.code, /travelTo\(w\.x, w\.y, w\.z\)/);
  const tries = 'Turn 40 [back to water seen] OK in 30.0s → Arrived\nTurn 41 [water bucket] FAILED in 1.0s → x\nTurn 42 [back to water seen] OK in 30.0s → Arrived';
  const again = JSON.parse(demoScript(req(`[milestone:water_bucket]\n# Recent actions (oldest first)\n${tries}\n${failed}\n${skills}`), 5));
  assert.doesNotMatch(again.code, /recall\(/, 'twice in ten turns at most');
  assert.match(again.code, /explore\(/);

  // On its way, with an earlier walk that "took longer": on to the water, not off exploring.
  const onWay =
    "LAST ACTION FAILED: SkillError: On the way to the water at (-610, 29, 339), 9 blocks off (17 nearer in the last 15 s), when this action's time ran out: call fillBucket('water') again to go on (before that: (-625, 74, 321): Walking there took longer than 15s (pathfinder: 300 plans))";
  const on = JSON.parse(demoScript(req(`[milestone:water_bucket]\n${onWay}\n${skills}`), 6));
  assert.match(on.code, /makeWaterBucket\(\)/);
  assert.doesNotMatch(on.code, /explore\(/);
});

test('the scripted provider fetches logs when a recipe needs a crafting table and there are no planks', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const failed = 'LAST ACTION FAILED: SkillError: This recipe needs a crafting table; there is none nearby or in inventory, and there are no planks to make one (craft one from 4 planks).';
  const r = JSON.parse(demoScript(req(`[milestone:iron_pickaxe]\n${failed}\n# Your learned skills\nNone yet.`), 5));
  assert.match(r.code, /mineBlock\('log'/);
});

test('the scripted provider makes a new furnace when it walked away from its own and has no cobblestone', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const failed = "LAST ACTION FAILED: SkillError: No furnace within 32 blocks or in inventory, and crafting one needs 8 cobblestone (have 0). Mine stone first (mineBlock('stone', 8)) or go back to a furnace you placed.";
  const r = JSON.parse(demoScript(req(`[milestone:food]\n${failed}\n# Your learned skills (all 1)\n- makeFurnace() — ...`), 9));
  assert.match(r.code, /makeFurnace\(\)/);
});

test('the scripted provider moves on when asked to rethink an error it has no rule for', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = '[milestone:iron_armor]\nLAST ACTION FAILED: SkillError: something odd\n# Rethink required\nYour last 3 attempts at "iron armour" failed:\n1. x\n# Your learned skills\nNone yet.';
  assert.match(JSON.parse(demoScript(req(p), 3)).code, /explore\('random'/);
});

test('the scripted provider remakes a stone pickaxe (not just a wooden one) when ore needs a better tool', async () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const failed = 'LAST ACTION FAILED: SkillError: iron_ore drops nothing without the right tool (e.g. copper_pickaxe). Craft one first.';
  const code: string = JSON.parse(demoScript(req(`[milestone:iron_armor]\n${failed}\n# Your learned skills\nNone yet.`), 7)).code;
  // Run the reply's code against a fake inventory: no tools, no cobblestone, one log.
  const inv: Record<string, number> = { log: 1 };
  const calls: string[] = [];
  const add = (k: string, n: number) => (inv[k] = (inv[k] ?? 0) + n);
  const api = {
    countItem: (k: string) => inv[k] ?? 0,
    mineBlock: async (k: string, n: number) => (calls.push(`mine ${k} ${n}`), add(k === 'stone' ? 'cobblestone' : k, n)),
    craftItem: async (k: string, n: number) => (calls.push(`craft ${k}`), add(k, n)),
  };
  const run = new Function(...Object.keys(api), `return (async () => {\n${code}\n})();`);
  await run(...Object.values(api));
  assert.deepEqual(calls, ['mine log 2', 'craft wooden_pickaxe', 'mine stone 3', 'craft stick', 'craft stone_pickaxe']);
});

test('the scripted provider makes a new iron pickaxe when it wore out or is wearing out before diamonds', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const plan = (p: string) => JSON.parse(demoScript(req(`[milestone:diamond_pickaxe]\n${p}\n# Your learned skills\nNone yet.`), 3));
  const broke = plan('Inventory (20 empty slots): stone_pickaxe x1, cobblestone x30\nLAST ACTION FAILED: SkillError: Diamond ore needs an iron pickaxe or better');
  assert.match(broke.code, /makeIronPickaxe\(\)/);
  assert.match(plan('Inventory (20 empty slots): stone_pickaxe x1, cobblestone x30').code, /makeIronPickaxe\(\)/, 'none left');
  const wearing = 'Inventory (20 empty slots): iron_pickaxe x1\nWearing out: iron_pickaxe (20/250 uses left); make another before it breaks';
  assert.match(plan(wearing).code, /makeIronPickaxe\(\)/);
  assert.doesNotMatch(plan('Inventory (20 empty slots): iron_pickaxe x2\nWearing out: iron_pickaxe (20/250 uses left)').code, /makeIronPickaxe\(\)/, 'a spare is held');
  assert.doesNotMatch(plan('Inventory (20 empty slots): iron_pickaxe x1').code, /makeIronPickaxe\(\)/);
});

test('tools with a fifth or less of their uses left show as wearing out', async () => {
  const { wearingOut } = await import('../../src/bot/inventory.js');
  const tool = (name: string, max: number, used: number) => ({ name, maxDurability: max, durabilityUsed: used, count: 1 });
  const bot = { inventory: { items: () => [tool('iron_pickaxe', 250, 230), tool('stone_sword', 131, 10), { name: 'dirt', count: 5 }, tool('shears', 238, 200)], slots: [] } };
  assert.deepEqual(
    wearingOut(bot as never).map((w) => `${w.name} ${w.left}/${w.max}`),
    ['iron_pickaxe 20/250', 'shears 38/238'],
  );
});

test('the scripted provider gets wood before remaking a worn iron pickaxe, and never answers a rethink with the same subgoal', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const base = '[milestone:iron_armor]\nPosition: x=10 y=70 z=10 (overworld)\nInventory (5 kinds): iron_pickaxe x1, cobblestone x40\nWearing out: iron_pickaxe (12 uses left)\n';
  const failed = 'LAST ACTION FAILED: SkillError: Missing ingredients for 4 stick: 2 more planks (any type) (need 2, have 0)\n';
  const skills = '# Your learned skills (all 2)\n- getIronIngots(n) — ...\n- makeIronPickaxe() — ...';
  // Worn pickaxe, no planks: logs first (it used to try the pickaxe again, 750 times).
  assert.match(JSON.parse(demoScript(req(base + failed + skills), 4)).code, /mineBlock\('log'/);
  // Worn pickaxe, nothing failed: remake it.
  assert.match(JSON.parse(demoScript(req(base + skills), 5)).code, /makeIronPickaxe\(\)/);
  // Asked to rethink "iron pickaxe" with no rule that fits better: somewhere new, not the same again.
  const rethink = '# Rethink required\nYour last 3 attempts at "iron pickaxe" failed:\n1. x\n';
  const r = JSON.parse(demoScript(req(base + 'LAST ACTION FAILED: SkillError: something odd\n' + rethink + skills), 6));
  assert.notEqual(r.subgoal, 'iron pickaxe');
  assert.match(r.code, /explore\('random'/);
  // Down a mine, somewhere new is along a tunnel (explore climbed a bot 58 blocks out of its gold mine).
  const gold =
    '[milestone:gold_helmet]\nPosition: x=10 y=-55 z=10 (overworld)\nInventory (5 kinds): diamond_pickaxe x1, cobbled_deepslate x40, gold_ingot x3\n' +
    'LAST ACTION FAILED: Error: gold ingots so far: 3 of 5 (raw gold 2, 2 more in the furnace)\n' +
    '# Rethink required\nYour last 3 attempts at "gold helmet" failed:\n1. x\n# Your learned skills (all 1)\n- makeGoldHelmet() — ...';
  const deep = JSON.parse(demoScript(req(gold), 6));
  assert.equal(deep.subgoal, 'tunnel on');
  assert.match(deep.code, /tunnel\('(north|east|south|west)', 12\)/);
});

test('the scripted provider goes somewhere else after five actions that each failed at once', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const turn = (n: number, sub: string, err: string) => `Turn ${n} [${sub}] FAILED in 0.${n % 10}s → ${err} | inventory: no change`;
  const lines = [60, 61, 62, 63, 64].map((n) =>
    n % 2
      ? turn(n, 'spare stone pickaxe', 'SkillError: This recipe needs a crafting table; there is none nearby or in inventory, and there are no planks to make one (craft one from 4 planks).')
      : turn(n, 'climb to the surface', 'SkillError: No safe way up from (-90060, 25, -60109) (gravel over (-90060, 27, -60109) every way). Tunnel a few blocks on and try again.'),
  );
  const p = (y: number, list: string[]) =>
    `[milestone:obsidian]\nPosition: x=-90060.5 y=${y} z=-60108.5 (overworld, plains)\n# Recent actions (oldest first)\n${list.join('\n')}\n\n# Your learned skills\nNone yet.`;
  const down = JSON.parse(demoScript(req(p(25, lines)), 7));
  assert.match(down.code, /tunnel\('west', 10\)/);
  assert.equal(down.subgoal, 'tunnel on');
  assert.match(JSON.parse(demoScript(req(p(70, lines)), 4)).code, /explore\('north', 32\)/, 'up top: walk on');
  // One of the five took a while (it did something): no breaking out.
  const slow = [...lines.slice(0, 4), lines[4]!.replace('FAILED in 0.4s', 'FAILED in 31.0s')];
  assert.notEqual(JSON.parse(demoScript(req(p(25, slow)), 7)).subgoal, 'tunnel on');
});

test('the scripted provider climbs to the surface before the bow stage when deep down, tunnelling on when the climb is blocked', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (y: number, recent = '') =>
    `[milestone:bow_arrows]\nPosition: x=69747.5 y=${y} z=-110233.5 (overworld, dripstone_caves)\nTime: day (6000/24000)\nInventory (5 kinds): iron_sword x1, cobblestone x40, gravel x10, arrow x12\n` +
    `# Recent actions (oldest first)\n${recent}\n\n# Your learned skills\nNone yet.`;
  const deep = JSON.parse(demoScript(req(p(-54)), 3));
  assert.equal(deep.subgoal, 'climb to the surface');
  assert.match(deep.code, /climbUp\(64\)/);
  // Up top: on with the bow.
  assert.notEqual(JSON.parse(demoScript(req(p(70)), 3)).subgoal, 'climb to the surface');
  // The climb just failed: not straight back into it, but on a few blocks along a tunnel (as its
  // error says), then up again from there; after two such failures, on with the bow down there.
  const failed = (n: number) => `Turn ${n} [climb to the surface] FAILED in 30.2s → SkillError: No safe way up | inventory: no change`;
  const tunnelled = (n: number) => `Turn ${n} [tunnel on] OK in 6.1s → Tunnelled 8 blocks west | inventory: +8 cobblestone`;
  const on = JSON.parse(demoScript(req(p(-54, failed(80))), 3));
  assert.equal(on.subgoal, 'tunnel on');
  assert.match(on.code, /tunnel\('west', 8\)/);
  assert.equal(JSON.parse(demoScript(req(p(-54, [failed(80), tunnelled(81)].join('\n'))), 4)).subgoal, 'climb to the surface');
  const twice = [failed(80), tunnelled(81), failed(82)].join('\n');
  assert.equal(JSON.parse(demoScript(req(p(-54, twice)), 5)).subgoal, 'tunnel on');
  const thrice = [failed(80), tunnelled(81), failed(82), tunnelled(83), failed(84)].join('\n');
  const given = JSON.parse(demoScript(req(p(-54, thrice)), 6)).subgoal;
  assert.ok(given !== 'climb to the surface' && given !== 'tunnel on', `on with the bow, not ${given}`);
});

test('the scripted provider makes an iron sword before the Nether, between steps that went well', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (inv: string, extra = '') =>
    `[milestone:nether_portal]\nPosition: x=10 y=-50 z=10 (overworld)\nEquipped: hand=stone_sword, offhand=shield, armor=iron_chestplate\nInventory (5 kinds): ${inv}\n${extra}# Your learned skills\nNone yet.`;
  // Recording 40 went into the Nether with a stone sword.
  const stone = JSON.parse(demoScript(req(p('diamond_pickaxe x1, obsidian x10, cobbled_deepslate x40')), 8));
  assert.equal(stone.subgoal, 'iron sword');
  assert.match(stone.code, /makeIronSword\(\)/);
  const iron = JSON.parse(demoScript(req(p('diamond_pickaxe x1, obsidian x10, iron_sword x1')), 8));
  assert.notEqual(iron.subgoal, 'iron sword');
  // After a failure its own rules come first.
  const failed = JSON.parse(demoScript(req(p('diamond_pickaxe x1, obsidian x10', 'LAST ACTION FAILED: SkillError: No lava to fill the bucket with\n')), 8));
  assert.notEqual(failed.subgoal, 'iron sword');
});

test('the scripted provider makes iron leggings and boots before the Nether, after the sword', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (inv: string, armor = 'iron_chestplate', extra = '', milestone = 'gold_helmet') =>
    `[milestone:${milestone}]\nPosition: x=10 y=-50 z=10 (overworld)\nEquipped: hand=diamond_pickaxe, offhand=shield, armor=${armor}\nInventory (5 kinds): ${inv}\n${extra}# Your learned skills\nNone yet.`;
  // Recording 40 went into the Nether in a chestplate alone.
  const bare = JSON.parse(demoScript(req(p('diamond_pickaxe x1, obsidian x10, iron_sword x1')), 8));
  assert.equal(bare.subgoal, 'leggings and boots');
  assert.match(bare.code, /makeIronLegsBoots\(\)/);
  const worn = JSON.parse(demoScript(req(p('diamond_pickaxe x1, obsidian x10, iron_sword x1', 'iron_chestplate iron_leggings iron_boots')), 8));
  assert.notEqual(worn.subgoal, 'leggings and boots');
  // The sword first: it is two ingots.
  const sword = JSON.parse(demoScript(req(p('diamond_pickaxe x1, obsidian x10, stone_sword x1')), 8));
  assert.equal(sword.subgoal, 'iron sword');
  // Not after a failure, nor in the Nether.
  const failed = JSON.parse(demoScript(req(p('diamond_pickaxe x1, obsidian x10, iron_sword x1', 'iron_chestplate', 'LAST ACTION FAILED: SkillError: No lava to fill the bucket with\n')), 8));
  assert.notEqual(failed.subgoal, 'leggings and boots');
  const nether = JSON.parse(demoScript(req(p('diamond_pickaxe x1, obsidian x10, iron_sword x1').replace('(overworld)', '(the_nether)')), 8));
  assert.notEqual(nether.subgoal, 'leggings and boots');
  // Before the obsidian cast starts, yes; not with it under way, nor with the portal still to build
  // (recording 41 went up for the iron with 9 of 10 cast and dug 60 blocks down again).
  const before = JSON.parse(demoScript(req(p('diamond_pickaxe x1, iron_sword x1', 'iron_chestplate', '', 'obsidian')), 8));
  assert.equal(before.subgoal, 'leggings and boots');
  const casting = JSON.parse(demoScript(req(p('diamond_pickaxe x1, obsidian x9, iron_sword x1', 'iron_chestplate', '', 'obsidian')), 8));
  assert.notEqual(casting.subgoal, 'leggings and boots');
  const portal = JSON.parse(demoScript(req(p('diamond_pickaxe x1, obsidian x10, iron_sword x1', 'iron_chestplate', '', 'nether_portal')), 8));
  assert.notEqual(portal.subgoal, 'leggings and boots');
  // A call that stopped with iron cooking is on its way: straight on (recording 56 took three such for
  // failures and went into the Nether in a chestplate). One that got no iron at all is not.
  const recent = (err: string) =>
    `# Recent actions (oldest first)\nTurn 54 [leggings and boots] FAILED in 57.0s → Error: ${err} | inventory: +19 cobbled_deepslate, -3 raw_iron\nLAST ACTION FAILED: Error: ${err}\n`;
  const cooking = JSON.parse(demoScript(req(p('diamond_pickaxe x1, iron_sword x1', 'iron_chestplate', recent('iron ingots so far: 0 of 11 (raw iron 0, 6 more in the furnace)'), 'obsidian')), 8));
  assert.equal(cooking.subgoal, 'leggings and boots');
  const none = JSON.parse(demoScript(req(p('diamond_pickaxe x1, iron_sword x1', 'iron_chestplate', recent('iron ingots so far: 0 of 11 (raw iron 0, 0 more in the furnace)'), 'obsidian')), 8));
  assert.notEqual(none.subgoal, 'leggings and boots');
});

test('the scripted provider makes an iron pickaxe, not another stone one, for ore that wants iron', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (inv: string, fail: string) =>
    `[milestone:gold_helmet]\nPosition: x=10 y=-50 z=10 (overworld)\nEquipped: hand=stone_pickaxe, offhand=shield, armor=\nInventory (5 kinds): ${inv}\nLAST ACTION FAILED: ${fail}\n# Your learned skills\nNone yet.`;
  const gold = 'SkillError: deepslate_gold_ore drops nothing without the right tool (e.g. iron_pickaxe). Craft one first.';
  // Recording 40 ended up with six stone pickaxes so. (A sword in the bag: with none, one is made first.)
  const stone = JSON.parse(demoScript(req(p('stone_sword x1, stone_pickaxe x2, cobbled_deepslate x40, stick x4', gold)), 8));
  assert.equal(stone.subgoal, 'iron pickaxe');
  assert.match(stone.code, /makeIronPickaxe\(\)/);
  // With no pickaxe at all, or for stone a wooden one won't mine, still the stone one first.
  const none = JSON.parse(demoScript(req(p('cobbled_deepslate x40, stick x4', gold)), 8));
  assert.equal(none.subgoal, 'remake pickaxe');
  const wood = JSON.parse(demoScript(req(p('wooden_pickaxe x1, stick x4', 'SkillError: stone drops nothing without the right tool (e.g. stone_pickaxe). Craft one first.')), 8));
  assert.equal(wood.subgoal, 'remake pickaxe');
});

test('dropped items age only while the bot is near them in their dimension', async () => {
  const { setDeathSpot, itemTimeLeft, itemsTicking, clearDeathSpot, ITEM_LIFETIME_MS } = await import('../../src/bot/deathSpot.js');
  const nether = { pos: new Vec3(162381, 56, 275079), dimension: 'the_nether' };
  assert.equal(itemsTicking(nether, 'the_nether', new Vec3(162400, 60, 275100)), true);
  assert.equal(itemsTicking(nether, 'overworld', new Vec3(162400, 60, 275100)), false, 'another dimension');
  assert.equal(itemsTicking(nether, 'the_nether', new Vec3(162381 + 400, 60, 275079)), false, 'far off');
  // Overworld spawn chunks may tick with nobody there.
  const home = { pos: new Vec3(10, 64, 10), dimension: 'overworld' };
  assert.equal(itemsTicking(home, 'the_nether', new Vec3(0, 64, 0), new Vec3(0, 64, 0)), true);

  const { bot, world } = setup();
  // Ends a few seconds ahead of the clock, so describe() below adds no time of its own.
  const t0 = Date.now() - 8 * 60_000 + 5000;
  setDeathSpot(bot as never, { at: t0, pos: nether.pos, dimension: 'the_nether', items: { diamond_pickaxe: 1 } });
  // Recording 40: died in the Nether, respawned in the Overworld, 7 minutes there.
  bot.game = { dimension: 'minecraft:overworld' };
  for (let t = t0; t <= t0 + 7 * 60_000; t += 1000) itemTimeLeft(bot as never, t);
  assert.equal(itemTimeLeft(bot as never, t0 + 7 * 60_000), ITEM_LIFETIME_MS);
  // Back through the portal and near them: now they age.
  bot.game = { dimension: 'minecraft:the_nether' };
  bot.entity = { position: new Vec3(162417, 70, 275047) };
  for (let t = t0 + 7 * 60_000; t <= t0 + 8 * 60_000; t += 1000) itemTimeLeft(bot as never, t);
  assert.equal(itemTimeLeft(bot as never, t0 + 8 * 60_000), ITEM_LIFETIME_MS - 60_000);

  // The prompt says where they are, and that the clock stands still while the bot is away.
  assert.match(world.describe(), /# Items you dropped when you died\n- At \(162381, 56, 275079\), \d+ blocks away: about 4 min/);
  bot.game = { dimension: 'minecraft:overworld' };
  assert.match(world.describe(), /- At \(162381, 56, 275079\) in the Nether; you are in the Overworld, so they do not age/);
  clearDeathSpot(bot as never);
  assert.doesNotMatch(world.describe(), /Items you dropped/);
});

test('the scripted provider goes back through the portal for gear dropped in the Nether', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const dropped = '# Items you dropped when you died\n- At (162381, 56, 275079) in the Nether; you are in the Overworld, so they do not age until you are back near them (about 4 min left then). Go back through the portal; recoverItems() fetches them.';
  const places = '# Places you know (recall(name) gives {x, y, z, dimension})\n- nether portal (overworld): (1299341, -58, 2200380) in the Overworld, 220 blocks away';
  const p = (extra: string, time = 6000, bag = 'stone_pickaxe x1, stone_sword x1, cooked_porkchop x1, dirt x4', health = 20) =>
    `[milestone:stone_pickaxe]\nTime: day (${time}/24000)\nPosition: x=1299290 y=64 z=2200164 (overworld)\nHealth: ${health}/20  Food: 20/20  Saturation: 4.2\nEquipped: hand=none, offhand=none, armor=\nInventory (2 kinds): ${bag}\n\n${extra}\n\n# Your learned skills\nNone yet.`;
  const back = JSON.parse(demoScript(req(p(`${dropped}\n\n${places}`)), 8));
  assert.equal(back.subgoal, 'recover items');
  assert.match(back.code, /recall\('nether portal \(overworld\)'\)/);
  assert.match(back.code, /return await recoverItems\(\)/);
  // No portal known this side: start over with wood, as before.
  assert.equal(JSON.parse(demoScript(req(p(dropped, 6000, 'dirt x4')), 8)).subgoal, 'remake pickaxe');
  // At night with no armour the night comes first: the items' clock stands still meanwhile.
  assert.equal(JSON.parse(demoScript(req(p(`${dropped}\n\n${places}`, 15000)), 8)).subgoal, 'wait out the night');
  // The portal 122 blocks down and no pickaxe to dig to it (recording 49): a pickaxe first.
  assert.match(JSON.parse(demoScript(req(p(`${dropped}\n\n${places}`, 6000, 'dirt x4')), 8)).subgoal, /pickaxe/);
  // No pickaxe, but the portal near the bot's own level, or in sight: back for the gear.
  const level = places.replace('(1299341, -58, 2200380)', '(1299341, 60, 2200380)');
  assert.equal(JSON.parse(demoScript(req(p(`${dropped}\n\n${level}`, 6000, 'stone_sword x1, cooked_porkchop x1, dirt x4')), 8)).subgoal, 'recover items');
  const seen = `${places}\n\nBlocks within 16: stone, nether_portal, obsidian`;
  assert.equal(JSON.parse(demoScript(req(p(`${dropped}\n\n${seen}`, 6000, 'stone_sword x1, cooked_porkchop x1, dirt x4')), 8)).subgoal, 'recover items');
  // Into the Nether, not bare or starving (recording 55: 3 health, no food or sword, through the
  // portal and sent straight back for food): a sword, and food or health, first.
  assert.notEqual(JSON.parse(demoScript(req(p(`${dropped}\n\n${seen}`, 6000, 'dirt x4')), 8)).subgoal, 'recover items');
  assert.notEqual(JSON.parse(demoScript(req(p(`${dropped}\n\n${seen}`, 6000, 'stone_sword x1, dirt x4', 3)), 8)).subgoal, 'recover items');
  assert.equal(JSON.parse(demoScript(req(p(`${dropped}\n\n${seen}`, 6000, 'stone_sword x1, cooked_beef x4, dirt x4', 3)), 8)).subgoal, 'recover items');
  // Food even at full health (recording 86: through at 18 health with nothing to eat, out among the
  // blazes and wither skeletons at 6, 487 blocks from the portal): 8 points or more, not 5.
  assert.notEqual(JSON.parse(demoScript(req(p(`${dropped}\n\n${seen}`, 6000, 'stone_sword x1, dirt x4', 18)), 8)).subgoal, 'recover items');
  assert.notEqual(JSON.parse(demoScript(req(p(`${dropped}\n\n${seen}`, 6000, 'stone_sword x1, bread x1, dirt x4', 20)), 8)).subgoal, 'recover items');
});

test('the scripted provider makes a stone pickaxe from what it carries when the last one wears out', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  // Recording 49 at turn 146, in a Nether fortress after its third pickaxe broke.
  const bag146 = 'netherrack x75, cobbled_deepslate x63, arrow x32, cobblestone x13, gravel x11, cooked_chicken x6, stick x3, stone_shovel x1, water_bucket x1, stone_sword x1, bow x1, iron_sword x1, crafting_table x1, shield x1';
  const p = (bag: string, extra = '') =>
    `[milestone:blaze_rods]\nPosition: x=274941.5 y=76 z=-224924.7 (the_nether, standing on netherrack)\nHealth: 20/20  Food: 20/20  Saturation: 4.2\nTime: day (0/24000)\nEquipped: hand=crafting_table, offhand=shield, armor=golden_helmet iron_chestplate iron_leggings iron_boots\nInventory (4 empty slots): ${bag}\n${extra}\n# Your learned skills\nNone yet.`;
  const made = JSON.parse(demoScript(req(p(bag146)), 8));
  assert.equal(made.subgoal, 'remake pickaxe');
  assert.match(made.code, /craftItem\('stone_pickaxe', 1\)/);
  // The last one nearly gone: a spare now. Plenty left, or another pickaxe carried: on with the stage.
  const worn = (left: number) => `Wearing out: diamond_pickaxe (${left}/1561 uses left); make another before it breaks\n`;
  assert.equal(JSON.parse(demoScript(req(p(`${bag146}, diamond_pickaxe x1`, worn(12))), 8)).subgoal, 'spare pickaxe');
  assert.doesNotMatch(JSON.parse(demoScript(req(p(`${bag146}, diamond_pickaxe x1`, worn(43))), 8)).subgoal, /pickaxe/);
  assert.doesNotMatch(JSON.parse(demoScript(req(p(`${bag146}, diamond_pickaxe x1, iron_pickaxe x1`, worn(12))), 8)).subgoal, /pickaxe/);
  // Nothing to make one with: not this rule.
  assert.notEqual(JSON.parse(demoScript(req(p(bag146.replace('stick x3, ', ''))), 8)).subgoal, 'remake pickaxe');
  // Tried and failed lately: not again at once.
  const failed = `# Recent actions (oldest first)\nTurn 146 [remake pickaxe] FAILED in 0.4s → SkillError: no crafting table | inventory: no change\n`;
  assert.notEqual(JSON.parse(demoScript(req(p(bag146, failed)), 8)).subgoal, 'remake pickaxe');
  // Blackstone makes one too.
  assert.match(JSON.parse(demoScript(req(p(bag146.replace(/cobbled_deepslate x63, |cobblestone x13, /g, '').replace('netherrack x75', 'blackstone x9'))), 8)).code, /stone_pickaxe/);
  // Side run 6, on a Nether ledge with no stone at all: a wooden one from the planks and logs carried.
  const side6 = 'gravel x13, gold_nugget x13, soul_sand x8, magma_block x3, string x3, birch_planks x3, cooked_beef x3, arrow x2, birch_log x2, cooked_mutton x2, coal x2, stone_axe x2, stone_sword x1, crafting_table x1, oak_planks x1, iron_chestplate x1, shield x1';
  const wooden = JSON.parse(demoScript(req(p(side6)), 8));
  assert.equal(wooden.subgoal, 'remake pickaxe');
  assert.match(wooden.code, /craftItem\('wooden_pickaxe', 1\)/);
  assert.notEqual(JSON.parse(demoScript(req(p(side6.replace(/birch_planks x3, |birch_log x2, |oak_planks x1, /g, ''))), 8)).subgoal, 'remake pickaxe');
  assert.notEqual(JSON.parse(demoScript(req(p(side6, failed)), 8)).subgoal, 'remake pickaxe');
  // Side run 8, all three worn out in the Nether: 4 diamonds, 14 stone and logs but no sticks. A
  // diamond one, the sticks from the logs; with no diamonds a stone one; with neither logs nor planks, no.
  const side8 = 'arrow x32, gravel x12, redstone x8, amethyst_block x7, gold_nugget x7, cooked_chicken x5, cobblestone x5, cobbled_deepslate x5, cooked_mutton x4, polished_blackstone_bricks x4, diamond x4, blackstone x4, crimson_stem x2, furnace x2, bucket x2, torch x1, raw_iron x1, acacia_planks x1, stone_sword x1, chicken x1, oak_sapling x1, bow x1, flint_and_steel x1, acacia_log x1, string x1, oak_log x1, crafting_table x1, crimson_fungus x1, stone_axe x1, iron_sword x1, golden_helmet x1, iron_chestplate x1, iron_leggings x1, iron_boots x1, shield x1';
  const diamond = JSON.parse(demoScript(req(p(side8)), 8));
  assert.equal(diamond.subgoal, 'remake pickaxe');
  assert.match(diamond.code, /craftItem\('diamond_pickaxe', 1\)/);
  assert.match(JSON.parse(demoScript(req(p(side8.replace('diamond x4, ', ''))), 8)).code, /craftItem\('stone_pickaxe', 1\)/);
  assert.notEqual(JSON.parse(demoScript(req(p(side8.replace(/crimson_stem x2, |acacia_planks x1, |acacia_log x1, |oak_log x1, /g, ''))), 8)).subgoal, 'remake pickaxe');
});

test('the scripted provider keeps going back for dropped gear while it lasts', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const dropped = "# Items you dropped when you died\n- At (3100026, -26, 2200287), 88 blocks away: about 3 min before they despawn (they age only while you are within about 128 blocks of them). recoverItems() walks back for them.";
  const fail = (n: number, label = 'recover items') => `Turn ${n} [${label}] FAILED in 1.2s → SkillError: Could not find a way to the death spot (3100026, -26, 2200287) (88 blocks away) | inventory: no change`;
  const ok = (n: number, label: string) => `Turn ${n} [${label}] OK in 28.8s → Mined 3/3 log | inventory: +3 oak_log`;
  const p = (recent: string[], time = 6000) =>
    `[milestone:stone_pickaxe]\nTime: day (${time}/24000)\nPosition: x=3099990 y=64 z=2200250 (overworld)\nEquipped: hand=none, offhand=none, armor=\nInventory (1 kinds): oak_log x3\n\n${dropped}\n\n# Recent actions (oldest first)\n${recent.join('\n')}\n\n# Your learned skills\nNone yet.`;
  // Recording 42: one failed try, then logs, then the night while its diamond pickaxe despawned.
  assert.equal(JSON.parse(demoScript(req(p([fail(155)])), 8)).subgoal, 'recover items');
  assert.equal(JSON.parse(demoScript(req(p([fail(155), ok(156, 'collect logs')], 13111)), 8)).subgoal, 'recover items', 'before the night');
  // Two failed tries in a row: something else for a turn.
  assert.notEqual(JSON.parse(demoScript(req(p([fail(155), fail(156)])), 8)).subgoal, 'recover items');
  // Given up on in recoverItems: not again.
  const gaveUp = `Turn 157 [recover items] FAILED in 0.1s → SkillError: The death spot (3100026, -26, 2200287) is 300 blocks away: too far to get there before the items despawn | inventory: no change\nLAST ACTION FAILED: SkillError: The death spot (3100026, -26, 2200287) is 300 blocks away: too far to get there before the items despawn`;
  assert.notEqual(JSON.parse(demoScript(req(p([gaveUp])), 8)).subgoal, 'recover items');
});

test('the scripted provider makes a stone axe early, as a player does', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (inv: string, o: { milestone?: string; dim?: string; failure?: string; recent?: string } = {}) =>
    `[milestone:${o.milestone ?? 'food'}]\nPosition: x=10 y=70 z=10 (${o.dim ?? 'overworld'}, standing on grass_block)\nEquipped: hand=stone_pickaxe, offhand=empty, armor=none\nInventory (6 kinds): ${inv}\n` +
    `${o.recent ? `# Recent actions (oldest first)\n${o.recent}\n` : ''}${o.failure ? `LAST ACTION FAILED: ${o.failure}\n` : ''}\n# Your learned skills\nNone yet.`;
  const subgoal = (inv: string, o?: Parameters<typeof p>[1]) => JSON.parse(demoScript(req(p(inv, o)), 8)).subgoal as string;
  const kit = 'stone_pickaxe x1, stone_sword x1, furnace x1, cobblestone x12, crafting_table x1, oak_planks x6';
  assert.equal(subgoal(kit), 'stone axe');
  assert.match(JSON.parse(demoScript(req(p(kit)), 8)).code, /craftStoneAxe\(\)/);
  // One carried already, no cobblestone, too little wood, no table nor planks for one, in the Nether,
  // down a mine, after a failure, or with a try failed lately: no.
  assert.notEqual(subgoal(`${kit}, stone_axe x1`), 'stone axe');
  assert.notEqual(subgoal(kit.replace('cobblestone x12', 'cobblestone x1')), 'stone axe');
  assert.notEqual(subgoal('stone_pickaxe x1, cobblestone x12, crafting_table x1, oak_planks x1'), 'stone axe');
  assert.notEqual(subgoal('stone_pickaxe x1, cobblestone x12, stick x4'), 'stone axe');
  assert.notEqual(subgoal(kit, { dim: 'the_nether', milestone: 'blaze_rods' }), 'stone axe');
  assert.notEqual(JSON.parse(demoScript(req(p(kit).replace('y=70', 'y=30')), 8)).subgoal, 'stone axe');
  assert.notEqual(subgoal(kit, { failure: 'SkillError: No stone within 48 blocks' }), 'stone axe');
  assert.notEqual(subgoal(kit, { recent: 'Turn 9 [stone axe] FAILED in 3.0s → SkillError: no table | inventory: no change' }), 'stone axe');
});

test('the scripted provider keeps at the leggings and boots when a call runs out of time with iron gained', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const timedOut = 'Turn 41 [leggings and boots] FAILED in 60.0s → ActionTimeoutError: Action timed out after 60s and was stopped. Split the work into smaller steps.';
  const p = (recent: string[], failure = '') =>
    `[milestone:obsidian]\nPosition: x=10 y=15 z=10 (overworld)\nEquipped: hand=diamond_pickaxe, offhand=shield, armor=iron_chestplate\nInventory (6 kinds): diamond_pickaxe x1, iron_sword x1, water_bucket x1, bucket x1, raw_iron x7, cobblestone x27\n\n# Recent actions (oldest first)\n${recent.join('\n')}\n${failure ? `LAST ACTION FAILED: ${failure}\n` : ''}\n# Your learned skills\nNone yet.`;
  // Recording 43: 7 raw iron mined, out of time putting a furnace down; it went on to the obsidian.
  const gained = `${timedOut} | inventory: +27 cobblestone, +7 raw_iron, +1 furnace`;
  const again = JSON.parse(demoScript(req(p([gained], 'ActionTimeoutError: Action timed out after 60s and was stopped. Split the work into smaller steps.')), 8));
  assert.equal(again.subgoal, 'leggings and boots');
  // Nothing gained: a real failure, left for a while.
  const none = `${timedOut} | inventory: +27 cobblestone`;
  assert.notEqual(JSON.parse(demoScript(req(p([none], 'ActionTimeoutError: Action timed out after 60s and was stopped.')), 8)).subgoal, 'leggings and boots');
  // Twice out of time: left for a while too.
  assert.notEqual(JSON.parse(demoScript(req(p([gained, gained.replace('Turn 41', 'Turn 42')], 'ActionTimeoutError: Action timed out after 60s and was stopped.')), 8)).subgoal, 'leggings and boots');
  // Out of time on the way to the crafting table, with iron gained: on the way too (recording 58).
  const table = 'SkillError: Ran out of time on the way to the crafting table at (-2600008, -14, -2899834) (3 blocks off): call again to craft there';
  const tableLine = `Turn 62 [leggings and boots] FAILED in 57.0s → ${table} | inventory: +12 raw_iron, +11 cobbled_deepslate, +1 iron_ingot`;
  assert.equal(JSON.parse(demoScript(req(p([tableLine], table)), 8)).subgoal, 'leggings and boots');
});

test('the scripted provider stocks food for the Nether while animals are about', async () => {
  const { foodPointsCarried } = await import('../../src/llm/scripted.js');
  assert.equal(foodPointsCarried('diamond_pickaxe x1, cooked_beef x3, bread x2, chicken x4, mutton x1'), 8 * 3 + 5 * 2 + 2);
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (o: { inv: string; y?: number; ents?: string; milestone?: string; dim?: string; failure?: string; seen?: string; recent?: string }) =>
    `[milestone:${o.milestone ?? 'diamond_pickaxe'}]\nPosition: x=10 y=${o.y ?? 70} z=10 (${o.dim ?? 'overworld'}, standing on grass_block)\nEquipped: hand=iron_pickaxe, offhand=shield, armor=iron_chestplate iron_leggings iron_boots\nInventory (8 kinds): ${o.inv}\nEntities within 32: ${o.ents ?? 'sheep 12m, sheep 15m'}\n${o.failure ? `LAST ACTION FAILED: ${o.failure}\n` : ''}` +
    `${o.recent ? `\n# Recent actions (oldest first)\n${o.recent}\n` : ''}${o.seen ? `\n# Animals seen lately (goToSeen(kind) walks back to them)\n${o.seen}\n` : ''}\n# Your learned skills\nNone yet.`;
  const subgoal = (o: Parameters<typeof p>[0]) => JSON.parse(demoScript(req(p(o)), 8)).subgoal as string;
  const kit = 'iron_pickaxe x1, iron_sword x1, water_bucket x1, furnace x1, coal x6, cobblestone x40';
  // Recording 43: 2 cooked chicken and some mutton when it went in.
  assert.equal(subgoal({ inv: `${kit}, cooked_chicken x2, mutton x2` }), 'food for the Nether');
  // Enough carried, no animals in sight, down a mine, in the Nether, or after a failure: no.
  assert.notEqual(subgoal({ inv: `${kit}, cooked_beef x12` }), 'food for the Nether');
  // Recording 60: about 60 points, eaten in 35 minutes at a spawner; recording 74: about 70, sent
  // back for food 24 minutes in. Up to 96 now.
  assert.equal(subgoal({ inv: `${kit}, cooked_beef x5` }), 'food for the Nether');
  assert.equal(subgoal({ inv: `${kit}, cooked_beef x8, cooked_chicken x2` }), 'food for the Nether');
  assert.notEqual(subgoal({ inv: `${kit}, cooked_chicken x2`, ents: 'zombie(hostile) 20m' }), 'food for the Nether');
  assert.notEqual(subgoal({ inv: `${kit}, cooked_chicken x2`, y: 12 }), 'food for the Nether');
  assert.notEqual(subgoal({ inv: `${kit}, cooked_chicken x2`, milestone: 'blaze_rods', dim: 'the_nether' }), 'food for the Nether');
  assert.notEqual(subgoal({ inv: `${kit}, cooked_chicken x2`, failure: 'SkillError: No fuel to smelt with' }), 'food for the Nether');
  // Back through the portal by day for the pearls: the same food (recording 70 went with too little).
  assert.equal(subgoal({ inv: `${kit}, cooked_chicken x2`, milestone: 'ender_pearls' }), 'food for the Nether');
  // On the way to the portal with none in sight, but pigs seen lately 120 blocks off: back to them
  // (recording 80 went in with 66 points and was sent back for food 13 minutes in).
  const { nearestFoodSeen } = await import('../../src/llm/scripted.js');
  const seen = '- 3 pigs at (130, 68, 10), 120 blocks away, 18 min ago\n- a goat at (12, 90, 40), 40 blocks away, 2 min ago\n- 2 sheep at (-200, 64, 10), 210 blocks away, 9 min ago';
  assert.equal(nearestFoodSeen(`x\n# Animals seen lately (goToSeen(kind) walks back to them)\n${seen}\n\n# Your notes`), 120);
  assert.equal(nearestFoodSeen('no list here'), undefined);
  const none = { inv: `${kit}, cooked_beef x8`, ents: 'zombie(hostile) 20m', milestone: 'enter_nether' };
  const back = JSON.parse(demoScript(req(p({ ...none, seen })), 8)) as { subgoal: string; code: string };
  assert.equal(back.subgoal, 'food for the Nether');
  assert.match(back.code, /huntAndCook\(2\)/);
  // None seen, seen too far off, only a goat seen, an earlier stage, or four such turns lately: no.
  assert.notEqual(subgoal(none), 'food for the Nether');
  assert.notEqual(subgoal({ ...none, seen: '- 3 pigs at (330, 68, 10), 320 blocks away, 18 min ago' }), 'food for the Nether');
  assert.notEqual(subgoal({ ...none, seen: '- a goat at (12, 90, 40), 40 blocks away, 2 min ago' }), 'food for the Nether');
  assert.notEqual(subgoal({ ...none, seen, milestone: 'diamond_pickaxe' }), 'food for the Nether');
  const tries = [1, 2, 3, 4].map((n) => `Turn ${n} [food for the Nether] OK in 20.0s → Back where 3 pigs were seen 18 min ago: a pig 11 blocks off | inventory: no change`).join('\n');
  assert.notEqual(subgoal({ ...none, seen, recent: tries }), 'food for the Nether');
  // Enough carried: no.
  assert.notEqual(subgoal({ ...none, inv: `${kit}, cooked_beef x12`, seen }), 'food for the Nether');
});

test('the scripted provider makes arrows for the blazes while chickens are about', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (o: { inv: string; y?: number; ents?: string; blocks?: string; milestone?: string; dim?: string; failure?: string; recent?: string }) =>
    `[milestone:${o.milestone ?? 'nether_portal'}]\nPosition: x=10 y=${o.y ?? 70} z=10 (${o.dim ?? 'overworld'}, standing on grass_block)\nEquipped: hand=iron_pickaxe, offhand=shield, armor=iron_chestplate iron_leggings iron_boots\nInventory (8 kinds): ${o.inv}\nBlocks within 16: ${o.blocks ?? 'grass_block, dirt, gravel'}\nEntities within 32: ${o.ents ?? 'chicken 9m, chicken 14m'}\n${o.failure ? `LAST ACTION FAILED: ${o.failure}\n` : ''}${o.recent ? `\n# Recent actions (oldest first)\n${o.recent}\n` : ''}\n# Your learned skills\nNone yet.`;
  const plan = (o: Parameters<typeof p>[0]) => JSON.parse(demoScript(req(p(o)), 8)) as { subgoal: string; code: string };
  const kit = 'diamond_pickaxe x1, iron_sword x1, water_bucket x1, cooked_beef x12, cobblestone x40, stick x8, bow x1';
  // Recording 72: 20 arrows went in, gone after 3 blazes in two minutes.
  const go = plan({ inv: `${kit}, arrow x20` });
  assert.equal(go.subgoal, 'arrows for the blazes');
  assert.equal(go.code, 'return await makeArrows(64);');
  assert.equal(plan({ inv: `${kit}, arrow x20, flint x6`, blocks: 'grass_block, dirt' }).subgoal, 'arrows for the blazes');
  // Enough arrows, no bow, no chickens, no flint nor gravel, down a mine, in the Nether, after a
  // failure, at another milestone, three tries lately, or a try that failed or made none: no.
  assert.notEqual(plan({ inv: `${kit}, arrow x50` }).subgoal, 'arrows for the blazes');
  assert.notEqual(plan({ inv: `${kit.replace(', bow x1', '')}, arrow x32` }).subgoal, 'arrows for the blazes');
  assert.notEqual(plan({ inv: `${kit}, arrow x32`, ents: 'sheep 12m' }).subgoal, 'arrows for the blazes');
  assert.notEqual(plan({ inv: `${kit}, arrow x32`, blocks: 'grass_block, dirt' }).subgoal, 'arrows for the blazes');
  assert.notEqual(plan({ inv: `${kit}, arrow x32`, y: 20 }).subgoal, 'arrows for the blazes');
  assert.notEqual(plan({ inv: `${kit}, arrow x32`, milestone: 'blaze_rods', dim: 'the_nether' }).subgoal, 'arrows for the blazes');
  assert.notEqual(plan({ inv: `${kit}, arrow x32`, failure: 'SkillError: No path' }).subgoal, 'arrows for the blazes');
  assert.notEqual(plan({ inv: `${kit}, arrow x32`, milestone: 'iron_armor' }).subgoal, 'arrows for the blazes');
  const made = (n: number) => `Turn ${n} [arrows for the blazes] OK in 40.0s → Arrows: 40/64 (made 8); 6 more crafts to go: call makeArrows(64) again | inventory: +8 arrow`;
  assert.equal(plan({ inv: `${kit}, arrow x40`, recent: [made(1), made(2)].join('\n') }).subgoal, 'arrows for the blazes');
  assert.notEqual(plan({ inv: `${kit}, arrow x40`, recent: [made(1), made(2), made(3)].join('\n') }).subgoal, 'arrows for the blazes');
  const none = 'Turn 4 [arrows for the blazes] OK in 40.0s → Arrows: 32/64; Flint: 0 (no gravel reached); 8 more crafts to go: call makeArrows(64) again | inventory: no change';
  assert.notEqual(plan({ inv: `${kit}, arrow x32`, recent: none }).subgoal, 'arrows for the blazes');
  // Recording 75: the first try went on flint (gravel broken), none made yet: on to the feathers.
  const flint = 'Turn 5 [arrows for the blazes] OK in 50.4s → Arrows: 8/64; flint 8/14 (broke 50 gravel); 14 more crafts to go: call makeArrows(64) again | inventory: +7 flint, -1 stone_shovel, -7 gravel';
  assert.equal(plan({ inv: `${kit}, arrow x8, flint x8`, recent: flint }).subgoal, 'arrows for the blazes');
  const feathers = 'Turn 6 [arrows for the blazes] OK in 50.0s → Arrows: 8/64; feathers 3/14 (killed 3 chickens); 14 more crafts to go: call makeArrows(64) again | inventory: +3 feather, +3 chicken';
  assert.equal(plan({ inv: `${kit}, arrow x8, flint x14`, recent: [flint, feathers].join('\n') }).subgoal, 'arrows for the blazes');
});

test('the scripted provider gets food before going through to the Nether short of it', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (o: { inv: string; y?: number; milestone?: string; dim?: string; failure?: string; recent?: string; rock?: boolean; tick?: number }) =>
    `[milestone:${o.milestone ?? 'blaze_rods'}]\nPosition: x=10 y=${o.y ?? 70} z=10 (${o.dim ?? 'overworld'}, standing on ${o.rock ? 'stone, under rock' : 'grass_block'})\n${o.tick !== undefined ? `Time: ${o.tick >= 13000 ? 'night' : 'day'} (${o.tick}/24000)\n` : ''}Equipped: hand=iron_sword, offhand=shield, armor=golden_helmet iron_chestplate iron_leggings iron_boots\nInventory (8 kinds): ${o.inv}\nEntities within 32: none\n${o.failure ? `LAST ACTION FAILED: ${o.failure}\n` : ''}${o.recent ? `\n# Recent actions (oldest first)\n${o.recent}\n` : ''}\n# Your learned skills\nNone yet.`;
  const plan = (o: Parameters<typeof p>[0]) => JSON.parse(demoScript(req(p(o)), 8)) as { subgoal: string; code: string };
  const kit = 'stone_pickaxe x1, iron_sword x1, cobblestone x40, netherrack x18';
  // Recording 62, back from a death: 3 raw beef, down a mine at y 26, about to go through.
  const down = plan({ inv: `${kit}, beef x3`, y: 26 });
  assert.equal(down.subgoal, 'up for food');
  assert.equal(down.code, 'return await climbUp(300);');
  // In the rock under a mountain at y 64: on up to the open sky (climbUp(64) went nowhere from there).
  assert.equal(plan({ inv: `${kit}, beef x3`, y: 64, rock: true }).code, 'return await climbUp(300);');
  assert.equal(plan({ inv: `${kit}, beef x3` }).subgoal, 'food before the Nether');
  assert.equal(plan({ inv: `${kit}, cooked_beef x3`, milestone: 'enter_nether' }).subgoal, 'food before the Nether');
  // Enough for the way there and back, in the Nether, after a failure, after a failed try, or six tries: no.
  assert.notEqual(plan({ inv: `${kit}, cooked_beef x6` }).subgoal, 'food before the Nether');
  // 32 points is no longer enough (recording 67 went in with 42 and was out 15 minutes later).
  assert.equal(plan({ inv: `${kit}, cooked_beef x4` }).subgoal, 'food before the Nether');
  assert.equal(plan({ inv: `${kit}, cooked_chicken x4, cooked_mutton x2, rabbit x1, beef x1` }).subgoal, 'food before the Nether');
  assert.notEqual(plan({ inv: `${kit}, beef x3`, dim: 'the_nether' }).subgoal, 'food before the Nether');
  assert.notEqual(plan({ inv: `${kit}, beef x3`, failure: 'SkillError: something' }).subgoal, 'food before the Nether');
  assert.notEqual(plan({ inv: `${kit}, beef x3`, recent: 'Turn 40 [food before the Nether] FAILED in 3.0s → SkillError: no animals' }).subgoal, 'food before the Nether');
  const six = Array.from({ length: 6 }, (_, i) => `Turn ${40 + i} [food before the Nether] OK in 50.0s → no animals in sight; explored`).join('\n');
  assert.notEqual(plan({ inv: `${kit}, beef x3`, recent: six }).subgoal, 'food before the Nether');
  // Back from the Nether for food, the food milestone taken up again by the portal at y -60
  // (recording 69): up first, not a random walk in the rock. On the surface, the hunt itself.
  const back = plan({ inv: `${kit}, carrot x1, rotten_flesh x5`, milestone: 'food', y: -60, rock: true });
  assert.equal(back.subgoal, 'up for food');
  assert.equal(back.code, 'return await climbUp(300);');
  assert.notEqual(plan({ inv: `${kit}, carrot x1`, milestone: 'food' }).subgoal, 'up for food');
  // The pearls' plan goes back through the portal by day, or from deep down: food first for that
  // trip too. Recording 70 set out for its portal at y -54 with little food and had to come back up.
  assert.equal(plan({ inv: `${kit}, beef x3`, milestone: 'ender_pearls', tick: 3000 }).subgoal, 'food before the Nether');
  assert.equal(plan({ inv: `${kit}, beef x3`, milestone: 'ender_pearls', tick: 15000, y: -54, rock: true }).code, 'return await climbUp(300);');
  // By night on the surface the pearls' hunt is up here (endermen walk the overworld at night): no.
  assert.notEqual(plan({ inv: `${kit}, beef x3`, milestone: 'ender_pearls', tick: 15000 }).subgoal, 'food before the Nether');
  assert.notEqual(plan({ inv: `${kit}, carrot x1`, milestone: 'food', y: -60, rock: true, recent: 'Turn 40 [up for food] FAILED in 3.0s → SkillError: stuck' }).subgoal, 'up for food');
});

test('the scripted provider cooks the raw meat it carries before the Nether', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (o: { inv: string; milestone?: string; dim?: string; failure?: string; recent?: string }) =>
    `[milestone:${o.milestone ?? 'enter_nether'}]\nPosition: x=10 y=70 z=10 (${o.dim ?? 'overworld'}, standing on grass_block)\nEquipped: hand=iron_sword, offhand=shield, armor=golden_helmet iron_chestplate iron_leggings iron_boots\nInventory (8 kinds): ${o.inv}\nEntities within 32: none\n${o.failure ? `LAST ACTION FAILED: ${o.failure}\n` : ''}${o.recent ? `\n# Recent actions (oldest first)\n${o.recent}\n` : ''}\n# Your learned skills\nNone yet.`;
  const plan = (o: Parameters<typeof p>[0]) => JSON.parse(demoScript(req(p(o)), 8)) as { subgoal: string; code: string };
  const kit = 'diamond_pickaxe x1, iron_sword x1, flint_and_steel x1, cobblestone x38';
  // Recording 53's bag as it went through: 13 raw chicken, 3 raw mutton, a furnace and 15 coal.
  const cook = plan({ inv: `${kit}, coal x15, chicken x13, cooked_beef x3, mutton x3, cooked_mutton x2, furnace x1` });
  assert.equal(cook.subgoal, 'cook for the Nether');
  assert.equal(cook.code, "return await smeltItem('mutton', 'auto', 3);");
  assert.equal(plan({ inv: `${kit}, coal x15, chicken x13, furnace x1`, milestone: 'gold_helmet' }).code, "return await smeltItem('chicken', 'auto', 4);");
  // Recording 87's bag by its portal: 4 raw chicken and 2 raw mutton, one coal. The chicken.
  const rec87 = plan({ inv: `${kit}, chicken x4, cooked_beef x3, cooked_chicken x2, mutton x2, cooked_mutton x2, coal x1, furnace x1` });
  assert.equal(rec87.subgoal, 'cook for the Nether');
  assert.equal(rec87.code, "return await smeltItem('chicken', 'auto', 4);");
  // No furnace or no fuel in the bag, two raw only, in the Nether, after a failure, or after a failed cook: no.
  assert.notEqual(plan({ inv: `${kit}, coal x15, chicken x13` }).subgoal, 'cook for the Nether');
  assert.notEqual(plan({ inv: `${kit}, chicken x13, furnace x1` }).subgoal, 'cook for the Nether');
  assert.notEqual(plan({ inv: `${kit}, coal x15, chicken x2, furnace x1` }).subgoal, 'cook for the Nether');
  assert.notEqual(plan({ inv: `${kit}, coal x15, chicken x13, furnace x1`, milestone: 'blaze_rods', dim: 'the_nether' }).subgoal, 'cook for the Nether');
  assert.notEqual(plan({ inv: `${kit}, coal x15, chicken x13, furnace x1`, failure: 'SkillError: something' }).subgoal, 'cook for the Nether');
  assert.notEqual(plan({ inv: `${kit}, coal x15, chicken x13, furnace x1`, recent: 'Turn 40 [cook for the Nether] FAILED: No furnace here' }).subgoal, 'cook for the Nether');
});

test('the scripted provider stocks blocks to build with before the Nether', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (o: { inv: string; y?: number; rock?: boolean; seen?: string; milestone?: string; dim?: string; failure?: string; recent?: string }) =>
    `[milestone:${o.milestone ?? 'enter_nether'}]\nPosition: x=10 y=${o.y ?? 70} z=10 (${o.dim ?? 'overworld'}, standing on stone${o.rock ? ', under rock' : ''})\nEquipped: hand=iron_sword, offhand=shield, armor=golden_helmet iron_chestplate iron_leggings iron_boots\nInventory (8 kinds): ${o.inv}\nEntities within 32: none\n${o.seen ? `Blocks within 16: ${o.seen}\n` : ''}${o.failure ? `LAST ACTION FAILED: ${o.failure}\n` : ''}${o.recent ? `\n# Recent actions (oldest first)\n${o.recent}\n` : ''}\n# Your learned skills\nNone yet.`;
  const plan = (o: Parameters<typeof p>[0]) => JSON.parse(demoScript(req(p(o)), 8)) as { subgoal: string; code: string };
  const kit = 'diamond_pickaxe x1, iron_sword x1, flint_and_steel x1, cooked_beef x8';
  // Recording 65 went in with about 70 blocks and was soon down to a handful.
  const deep = plan({ inv: `${kit}, cobbled_deepslate x40, cobblestone x30`, y: -55, rock: true });
  assert.equal(deep.subgoal, 'blocks for the Nether');
  assert.equal(deep.code, "return await tunnel('ahead', 32);");
  const top = plan({ inv: `${kit}, cobblestone x30`, seen: 'grass_block 80, stone 40, dirt 30', milestone: 'blaze_rods' });
  assert.equal(top.subgoal, 'blocks for the Nether');
  assert.equal(top.code, "return await mineBlock('stone', 48);");
  // Every kind counts: 64 cobblestone and 40 netherrack are enough.
  assert.notEqual(plan({ inv: `${kit}, cobblestone x64, netherrack x40`, y: -55, rock: true }).subgoal, 'blocks for the Nether');
  // No stone in sight up top, no pickaxe, in the Nether, after a failure, a failed try, or three tries: no.
  assert.notEqual(plan({ inv: `${kit}, cobblestone x30`, seen: 'grass_block 80, dirt 30' }).subgoal, 'blocks for the Nether');
  assert.notEqual(plan({ inv: 'iron_sword x1, cooked_beef x8, cobblestone x30', y: -55, rock: true }).subgoal, 'blocks for the Nether');
  assert.notEqual(plan({ inv: `${kit}, cobblestone x30`, y: 60, rock: true, milestone: 'blaze_rods', dim: 'the_nether' }).subgoal, 'blocks for the Nether');
  assert.notEqual(plan({ inv: `${kit}, cobblestone x30`, y: -55, rock: true, failure: 'SkillError: something' }).subgoal, 'blocks for the Nether');
  assert.notEqual(plan({ inv: `${kit}, cobblestone x30`, y: -55, rock: true, recent: 'Turn 40 [blocks for the Nether] FAILED in 3.0s → SkillError: lava ahead' }).subgoal, 'blocks for the Nether');
  const three = Array.from({ length: 3 }, (_, i) => `Turn ${40 + i} [blocks for the Nether] OK in 50.0s → Tunnelled 32 blocks`).join('\n');
  assert.notEqual(plan({ inv: `${kit}, cobblestone x30`, y: -55, rock: true, recent: three }).subgoal, 'blocks for the Nether');
  // A try that got nowhere ends it: recording 83's portal stood in the deep dark, where the tunnel
  // stops at once by sculk, and three turns running tunnelled 0 blocks.
  const nowhere = "Turn 106 [blocks for the Nether] OK in 0.0s → Tunnelled 0 blocks north to (-644, -59, 306) (stopped: the deep dark's sculk at (-644, -54, 308); a warden comes when it shrieks) | no change";
  assert.notEqual(plan({ inv: `${kit}, cobblestone x30`, y: -55, rock: true, recent: nowhere }).subgoal, 'blocks for the Nether');
  const some = 'Turn 106 [blocks for the Nether] OK in 30.0s → Tunnelled 12 blocks north to (-644, -59, 294) | +24 cobbled_deepslate';
  assert.equal(plan({ inv: `${kit}, cobblestone x30`, y: -55, rock: true, recent: some }).subgoal, 'blocks for the Nether');
});

test('the scripted provider goes back through the portal for food when it runs out in the Nether', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (o: { inv: string; health?: number; food?: number; notes?: boolean; dim?: string; at?: string; recent?: string }) =>
    `[milestone:blaze_rods]\nPosition: ${o.at ?? 'x=-300222 y=87 z=-262853'} (${o.dim ?? 'the_nether'}, standing on nether_bricks)\nHealth: ${o.health ?? 6}/20  Food: ${o.food ?? 17}/20  Saturation: 0\nEquipped: hand=iron_sword, offhand=shield, armor=golden_helmet iron_chestplate\nInventory (6 kinds): ${o.inv}\nEntities within 32: blaze(hostile) 14m\n\n${o.notes === false ? '' : '# Your notes\n- nether portal (the_nether): (-300003, 58, -262495)\n- nether fortress: (-300077, 58, -262803)\n\n'}${o.recent ? `# Recent actions (oldest first)\n${o.recent}\n\n` : ''}# Your learned skills\nNone yet.`;
  const plan = (o: Parameters<typeof p>[0]) => JSON.parse(demoScript(req(p(o)), 8)) as { subgoal: string; code: string };
  const kit = 'diamond_pickaxe x1, iron_sword x1, cobblestone x40, flint_and_steel x1';
  // Recording 43: no food left, 6 health and 17 food, in a hole by a blaze spawner for 8 minutes.
  const back = plan({ inv: kit });
  assert.equal(back.subgoal, 'back for food');
  assert.match(back.code, /recall\('nether portal \(the_nether\)'\)/);
  // Food carried, or at full health and fed, or no portal known, or in the Overworld: not this.
  // (Food carried, or at full health and fed by the portal, or no portal known, or in the Overworld: not this.)
  assert.notEqual(plan({ inv: `${kit}, cooked_beef x5` }).subgoal, 'back for food');
  const byPortal = 'x=-300010 y=58 z=-262500';
  assert.notEqual(plan({ inv: kit, health: 20, food: 20, at: byPortal }).subgoal, 'back for food');
  assert.notEqual(plan({ inv: kit, notes: false }).subgoal, 'back for food');
  assert.notEqual(plan({ inv: kit, dim: 'overworld' }).subgoal, 'back for food');
  // Recording 60: fought on to its last bite 360 blocks from the portal, set off at 6 health, and
  // was killed 20 blocks short of it. Under WAY_BACK_FOOD points that far off: back at any health.
  const margin = plan({ inv: `${kit}, cooked_mutton x2`, health: 20, food: 20 });
  assert.equal(margin.subgoal, 'back for food');
  assert.equal(plan({ inv: kit, health: 20, food: 20 }).subgoal, 'back for food');
  assert.notEqual(plan({ inv: `${kit}, cooked_mutton x2`, health: 20, food: 20, at: byPortal }).subgoal, 'back for food');
  // 420 blocks off, the margin grows with the way back (see wayBackFood): 38 points. Recording 81's bot
  // began a turn 545 blocks out with 21 and ended it with only raw chicken, walled in at 13 health.
  assert.equal(wayBackFood(420), 38);
  assert.equal(wayBackFood(60), WAY_BACK_FOOD);
  assert.equal(wayBackFood(5000), 48);
  assert.equal(plan({ inv: `${kit}, cooked_mutton x6`, health: 20, food: 20 }).subgoal, 'back for food');
  assert.notEqual(plan({ inv: `${kit}, cooked_mutton x7`, health: 20, food: 20 }).subgoal, 'back for food');
  // Recording 67: on the way back, a walk left it 61 blocks from the portal, inside WAY_BACK_FAR, and
  // it turned round for the fortress. Once on the way, on to the portal.
  const near = 'x=-300030 y=58 z=-262540';
  const onWay = (r: string) => plan({ inv: `${kit}, cooked_mutton x2`, health: 20, food: 20, at: near, recent: r });
  const walked = 'Turn 115 [back for food] OK in 52.1s → Travelled 94 blocks and 4 down towards (-300003, 58, -262495); 61 and 52 down left: call travelTo again | inventory: +120 netherrack';
  const on = onWay(walked);
  assert.equal(on.subgoal, 'back for food');
  assert.match(on.code, /travelTo/);
  assert.equal(onWay('Turn 122 [back for food] INTERRUPTED after 4.0s → reflex: fight a piglin | inventory: no change').subgoal, 'back for food');
  // Side run 11: the walk arrived by the portal, and the next turn went back to the fortress 211
  // blocks off, to be sent home again from there, five times over. Arrived: in through it.
  const arrived = plan({ inv: `${kit}, cooked_mutton x2`, health: 20, food: 20, at: byPortal, recent: 'Turn 132 [back for food] OK in 33.5s → Arrived at (-300003, 58, -262495) | inventory: +5 basalt' });
  assert.equal(arrived.subgoal, 'back for food');
  assert.match(arrived.code, /enterPortal\(\)/);
  // Recording 85: arrived by the portal, it made a stone pickaxe and a bow there, then set off back to
  // its fortress 1250 blocks off. A craft or two on the spot since: still on through the portal.
  const crafts = 'Turn 133 [remake pickaxe] OK in 3.3s → Crafted 1 stone_pickaxe (now have 1) | inventory: +1 stone_pickaxe\nTurn 134 [bow from string] OK in 5.4s → Crafted 1 bow (now have 1) | inventory: +1 bow';
  const crafted = plan({ inv: `${kit}, cooked_mutton x2`, health: 20, food: 20, at: byPortal, recent: `Turn 132 [back for food] OK in 48.0s → Travelled 135 blocks and 17 down towards (-300003, 58, -262495); 2 left: call travelTo again | inventory: no change\n${crafts}` });
  assert.equal(crafted.subgoal, 'back for food');
  assert.match(crafted.code, /enterPortal\(\)/);
  // Not after another kind of turn, and not once the food carried is enough for the way.
  assert.notEqual(onWay('Turn 115 [blaze rods] OK in 52.1s → Travelled 54 blocks south | inventory: no change').subgoal, 'back for food');
  assert.notEqual(onWay(`Turn 115 [blaze rods] OK in 52.1s → Travelled 54 blocks south | inventory: no change\n${crafts}`).subgoal, 'back for food');
  // Enough means for the way back from the fortress it would turn round for (317 blocks from the
  // portal here: 31 points), not from where it stands. Recording 87's bot, sent home 561 blocks out,
  // turned round for its fortress whenever a walk took it a little nearer the portal, three times in
  // 8 minutes: 3 mutton (18) is enough from 45 blocks off, not from the fortress.
  assert.equal(plan({ inv: `${kit}, cooked_mutton x3`, health: 20, food: 20, at: near, recent: walked }).subgoal, 'back for food');
  assert.notEqual(plan({ inv: `${kit}, cooked_mutton x6`, health: 20, food: 20, at: near, recent: walked }).subgoal, 'back for food');
  // No fortress known: from where it stands, as before.
  const noFort = p({ inv: `${kit}, cooked_mutton x3`, health: 20, food: 20, at: near, recent: walked }).replace(/^- nether fortress: .*\n/m, '');
  assert.notEqual((JSON.parse(demoScript(req(noFort), 8)) as { subgoal: string }).subgoal, 'back for food');
  // Recording 69: 1 block across and 17 over the portal, enterPortal failed and the bot went off for
  // another fortress. One failed turn is tried again; two in the last six are not.
  const fail = (n: number) => `Turn ${117 + n} [back for food] FAILED in 0.6s → SkillError: Could not get into the portal at (-300003, 58, -262495) | inventory: no change`;
  assert.equal(plan({ inv: `${kit}, cooked_mutton x2`, health: 20, food: 20, at: byPortal, recent: `${walked}\n${fail(0)}` }).subgoal, 'back for food');
  assert.notEqual(plan({ inv: `${kit}, cooked_mutton x2`, health: 20, food: 20, at: byPortal, recent: `${walked}\n${fail(0)}\n${fail(1)}` }).subgoal, 'back for food');
});

test('the scripted provider goes round a fortress whose floors it cannot get to, as killBlazes says', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  // Side run 1: killBlazes on the same floors out of reach, 276 times in 15 minutes.
  const p = (extra: string) =>
    `[milestone:blaze_rods]\nPosition: x=-413933.5 y=54 z=-362519.5 (the_nether, standing on basalt)\nHealth: 20/20  Food: 20/20  Saturation: 4.2\nTime: day (0/24000)\nEquipped: hand=iron_sword, offhand=shield, armor=golden_helmet iron_chestplate\nInventory (8 empty slots): basalt x40, cooked_beef x6, iron_pickaxe x1\nBlocks within 16: nether_bricks 400, basalt 5310\n${extra}\n# Your learned skills\nNone yet.`;
  const err = "LAST ACTION FAILED: SkillError: No blaze spawner in the part of this fortress the bot can walk; the floors at (-413936, 72, -362517) are out of reach with no way down found: findFortress('<another direction>') to come at it from another side, or another fortress\n";
  const ways = [0, 1, 2, 3].map((i) => JSON.parse(demoScript(req(p(err)), i)));
  for (const w of ways) assert.equal(w.subgoal, 'round the fortress');
  assert.deepEqual(ways.map((w) => /findFortress\('(\w+)'\)/.exec(w.code)?.[1]), ['north', 'east', 'south', 'west']);
  // Without that failure: killBlazes, the fortress being in sight.
  const code = JSON.parse(demoScript(req(p('')), 0)).code as string;
  assert.match(code, /killBlazes/);
  // Out of sight of it: back to the fortress it knows (recording 67 searched on south for a new one),
  // but not while going round one with no spawner to be got at.
  assert.match(code, /\['blazes seen', 'nether fortress'\][\s\S]*recall\(name\)[\s\S]*travelTo\(fort\.x, fort\.y, fort\.z\)[\s\S]*findFortress\(\)/);
  const round = JSON.parse(demoScript(req(p("# Recent actions (oldest first)\nTurn 40 [round the fortress] OK in 50.0s → Travelled 30 blocks north | inventory: no change\n")), 0)).code as string;
  assert.doesNotMatch(round, /recall\(name\)/);
  assert.match(round, /findFortress\(\)/);
});

test('blazes seen are saved apart from the fortress, and a fortress walked over is not gone back to (recording 89)', async () => {
  const { markFortressDone } = await import('../../src/bot/sightings.js');
  const s = setup();
  s.bot.game = { dimension: 'minecraft:the_nether' };
  move(s.bot, -588.5, 50, 24.5);
  s.progress.state.places['nether fortress'] = { x: -588, y: 50, z: 24, dimension: 'the_nether', at: '', by: 'auto' };
  // A blaze 20 blocks off in plain sight: the bot's own spot is saved (a walk can end there).
  s.bot.entities = { 1: { name: 'blaze', position: new Vec3(-575, 58, 38) } };
  s.world.noteBlazes();
  assert.deepEqual([s.progress.state.places['blazes seen']?.x, s.progress.state.places['blazes seen']?.z], [-589, 24]);
  // Seen again within 48 blocks of that spot: left as it is; none within 48 blocks: nothing saved.
  move(s.bot, -560.5, 50, 24.5);
  s.world.noteBlazes();
  assert.equal(s.progress.state.places['blazes seen']?.x, -589);
  s.bot.entities = { 1: { name: 'blaze', position: new Vec3(-100, 58, 38) } };
  move(s.bot, -400.5, 50, 24.5);
  s.world.noteBlazes();
  assert.equal(s.progress.state.places['blazes seen']?.x, -589);
  // Not in the Overworld.
  s.bot.game = { dimension: 'minecraft:overworld' };
  s.bot.entities = { 1: { name: 'blaze', position: new Vec3(-395, 58, 30) } };
  s.world.noteBlazes();
  assert.equal(s.progress.state.places['blazes seen']?.x, -589);
  s.bot.game = { dimension: 'minecraft:the_nether' };
  // A second fortress near the portal takes the fortress's place; the blazes stay where they were.
  s.progress.state.places['nether fortress'] = { x: -283, y: 53, z: -14, dimension: 'the_nether', at: '', by: 'auto' };
  move(s.bot, -280.5, 53, -10.5);
  assert.doesNotMatch(s.world.describe(), /walked over/);
  // Walked over with no spawner: the prompt says so beside that fortress, not beside the blazes.
  markFortressDone(s.bot, new Vec3(-284, 53, -13));
  const described = s.world.describe();
  assert.match(described, /- nether fortress: \(-283, 53, -14\) in the Nether[^\n]*; walked over 1 min ago/);
  assert.match(described, /- blazes seen: \(-589, 50, 24\) in the Nether, \d+ blocks away$/m);
  // Forgotten after 30 minutes.
  markFortressDone(s.bot, new Vec3(-284, 53, -13), Date.now() - 31 * 60_000);
  assert.doesNotMatch(s.world.describe(), /walked over/);

  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const prompt = (places: string, recent = '', failure = '') =>
    `[milestone:blaze_rods]\nPosition: x=-280.5 y=53 z=-10.5 (the_nether, standing on netherrack)\nHealth: 20/20  Food: 20/20  Saturation: 4.2\nTime: day (0/24000)\nEquipped: hand=iron_sword, offhand=shield, armor=golden_helmet iron_chestplate\nInventory (8 empty slots): netherrack x40, cooked_beef x6, iron_pickaxe x1\nBlocks within 16: netherrack 5310\n${failure}# Places you know (recall(name) gives {x, y, z, dimension})\n${places}\n\n# Recent actions (oldest first)\n${recent}\n\n# Your learned skills\nNone yet.`;
  const fortDone = "- nether fortress: (-283, 53, -14) in the Nether, 5 blocks away; walked over 1 min ago with no blaze spawner found within 96 blocks: look for another part of it or another fortress (findFortress('<direction>')), not back here";
  const blazes = '- blazes seen: (-589, 50, 24) in the Nether, 310 blocks away';
  const walkedOver = "LAST ACTION FAILED: SkillError: Walked this fortress over and found no blaze spawner within 96 blocks: findFortress('<another direction>') to look for another part of it or another fortress\n";
  const plan = (places: string, recent = '', failure = '') => JSON.parse(demoScript(req(prompt(places, recent, failure)), 0)) as { subgoal: string; code: string };
  // Walked over, blazes seen elsewhere: back to them, not a search round this fortress.
  const back = plan(`${fortDone}\n${blazes}`, '', walkedOver);
  assert.equal(back.subgoal, 'back to the blazes');
  assert.match(back.code, /recall\('blazes seen'\)[\s\S]*travelTo\(p\.x, p\.y, p\.z\)/);
  // No blazes seen, or those walked over too: another fortress, as before.
  assert.equal(plan(fortDone, '', walkedOver).subgoal, 'find another fortress');
  assert.equal(plan(`${fortDone}\n${blazes}; walked over 3 min ago with no blaze spawner found`, '', walkedOver).subgoal, 'find another fortress');
  // The next turn after the search went off: not back to the fortress walked over (it walked back
  // 13 times in 30 minutes), but to the blazes, and on with the search once those are walked over.
  const next = plan(`${fortDone}\n${blazes}`, 'Turn 477 [find another fortress] OK in 54.3s → Travelled 111 blocks south | inventory: no change');
  assert.doesNotMatch(next.code, /recall\(name\)/);
  assert.match(next.code, /findFortress\(\)/);
  const later = plan(`${fortDone}\n${blazes}`, 'Turn 470 [blaze rods] OK in 50.0s → Travelled 60 blocks | inventory: no change');
  assert.match(later.code, /for \(const name of \['blazes seen'\]\)/);
  const none = plan(fortDone, 'Turn 470 [blaze rods] OK in 50.0s → Travelled 60 blocks | inventory: no change');
  assert.doesNotMatch(none.code, /recall\(name\)/);
});

test('the scripted provider cuts wood once up from a mine for it, before going back down (recording 58)', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (y: number, recent: string[]) =>
    `[milestone:obsidian]\nPosition: x=10 y=${y} z=10 (overworld, standing on grass_block)\nHealth: 20/20  Food: 20/20  Saturation: 5\nTime: day (3000/24000)\nEquipped: hand=diamond_pickaxe, offhand=shield, armor=iron_chestplate\nInventory (6 kinds): diamond_pickaxe x1, iron_sword x1, water_bucket x1, bucket x1, raw_iron x12, cobblestone x40\n\n# Recent actions (oldest first)\n${recent.join('\n')}\n\n# Your learned skills\nNone yet.`;
  const plan = (y: number, recent: string[]) => JSON.parse(demoScript(req(p(y, recent)), 8)) as { subgoal: string; code: string };
  const noWood = 'Turn 62 [leggings and boots] FAILED in 57.0s → SkillError: This recipe needs a crafting table; the one at (-2600008, -14, -2899834) is out of reach and there are no planks to make one (craft one from 4 planks). | inventory: +12 raw_iron';
  const climbed = 'Turn 63 [climb to the surface] OK in 55.7s → Climbed from y -13 to y 62 at (10, 62, 10) (71 steps) (stopped to stay within the time limit; call again to go on) | inventory: +34 cobblestone';
  // Up top: logs, not straight back down for the lava.
  const up = plan(62, [noWood, climbed]);
  assert.equal(up.subgoal, 'collect logs');
  assert.match(up.code, /mineBlock\('log', 4\)/);
  // Stopped half way up: on up.
  assert.equal(plan(20, [noWood, climbed.replace('to y 62', 'to y 20')]).subgoal, 'climb to the surface');
  // A climb for something else: not this rule.
  const other = 'Turn 62 [find iron] FAILED in 30.0s → SkillError: No iron_ore within 48 blocks | inventory: no change';
  assert.notEqual(plan(62, [other, climbed]).subgoal, 'collect logs');
});

test('the scripted provider takes a few logs from a tree close by before going down a mine short of wood', () => {
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (o: { inv: string; milestone?: string; y?: number; tree?: string; time?: number; failure?: string; recent?: string; armor?: string }) =>
    `[milestone:${o.milestone ?? 'iron_pickaxe'}]\nPosition: x=-3300255 y=${o.y ?? 100} z=6100435 (overworld, standing on grass_block)\nTime: ${(o.time ?? 6000) >= 13000 ? 'night' : 'day'} (${o.time ?? 6000}/24000)\nEquipped: hand=stone_pickaxe, offhand=empty, armor=${o.armor ?? 'none'}\nInventory (6 kinds): ${o.inv}\nNearest notable blocks: stone (-3300255, 99, 6100437) 2m; ${o.tree ?? 'oak_log (-3300259, 101, 6100433) 5m'}\nEntities within 32: none\n${o.failure ? `LAST ACTION FAILED: ${o.failure}\n` : ''}${o.recent ? `\n# Recent actions (oldest first)\n${o.recent}\n` : ''}\n# Your learned skills\nNone yet.`;
  const plan = (o: Parameters<typeof p>[0]) => JSON.parse(demoScript(req(p(o)), 8)) as { subgoal: string; code: string };
  // Side run 6 at y 100, about to dig down for the night: a log, 2 sticks, a stone pickaxe.
  const kit = 'stone_pickaxe x1, stone_sword x1, stone_axe x1, cobblestone x30, torch x6, iron_ingot x3, crafting_table x1, shield x1';
  const short = plan({ inv: `${kit}, oak_log x1, stick x2`, time: 14000 });
  assert.equal(short.subgoal, 'wood to take down');
  assert.equal(short.code, "return await mineBlock('log', 2);");
  assert.equal(plan({ inv: `${kit}, oak_planks x1` }).code, "return await mineBlock('log', 3);");
  // The wood for what is still to make down there on top (recording 89): the shield's 6 planks before
  // the armour is done, a table's 4 if none is carried.
  const bare = kit.replace(', crafting_table x1, shield x1', '');
  assert.equal(plan({ inv: `${bare}, crafting_table x1, oak_log x3` }).code, "return await mineBlock('log', 2);");
  assert.equal(plan({ inv: `${bare}, oak_log x3` }).code, "return await mineBlock('log', 3);");
  assert.equal(plan({ inv: `${bare}, shield x1, oak_log x3` }).code, "return await mineBlock('log', 2);");
  assert.notEqual(plan({ inv: `${bare}, crafting_table x1, oak_log x5` }).subgoal, 'wood to take down');
  assert.notEqual(plan({ inv: `${bare}, crafting_table x1, oak_log x3`, milestone: 'water_bucket', armor: 'iron_chestplate' }).subgoal, 'wood to take down');
  // Three logs' worth carried, no tree close (far, or well below), down a mine, after a failure or a
  // failed trip, with a diamond pickaxe, or at night with no armour for a stage it waits out: no.
  assert.notEqual(plan({ inv: `${kit}, oak_log x3` }).subgoal, 'wood to take down');
  assert.notEqual(plan({ inv: `${kit}, oak_log x1`, tree: 'oak_log (-3300259, 101, 6100470) 36m' }).subgoal, 'wood to take down');
  assert.notEqual(plan({ inv: `${kit}, oak_log x1`, tree: 'oak_log (-3300259, 80, 6100433) 21m' }).subgoal, 'wood to take down');
  assert.notEqual(plan({ inv: `${kit}, oak_log x1`, y: 40 }).subgoal, 'wood to take down');
  assert.notEqual(plan({ inv: `${kit}, oak_log x1`, failure: 'SkillError: something' }).subgoal, 'wood to take down');
  assert.notEqual(plan({ inv: `${kit}, oak_log x1`, recent: "Turn 20 [wood to take down] FAILED in 30.0s → SkillError: Could not mine any log" }).subgoal, 'wood to take down');
  assert.notEqual(plan({ inv: `${kit}, oak_log x1, diamond_pickaxe x1` }).subgoal, 'wood to take down');
  assert.notEqual(plan({ inv: `${kit}, oak_log x1`, milestone: 'obsidian', time: 14000 }).subgoal, 'wood to take down');
  // Bound for the Nether: more, diamond pickaxe or not. Recording 69 by a spruce before it dug down
  // for diamonds, with 2 logs, 2 planks and 5 sticks (12 planks' worth), went through with a log and
  // a stick.
  const r69 = 'iron_pickaxe x1, stone_pickaxe x1, iron_sword x1, cobblestone x40, oak_log x2, oak_planks x2, stick x5';
  for (const milestone of ['bow_arrows', 'diamond_pickaxe', 'nether_portal', 'enter_nether']) {
    const nether = plan({ inv: r69, milestone, armor: 'iron_chestplate' });
    assert.equal(nether.subgoal, 'wood for the Nether', milestone);
    assert.equal(nether.code, "return await mineBlock('log', 3);");
  }
  assert.equal(plan({ inv: `${r69}, diamond_pickaxe x1`, milestone: 'obsidian', armor: 'iron_chestplate' }).subgoal, 'wood for the Nether');
  assert.notEqual(plan({ inv: `${r69}, birch_log x3`, milestone: 'diamond_pickaxe', armor: 'iron_chestplate' }).subgoal, 'wood for the Nether');
  assert.notEqual(plan({ inv: r69, milestone: 'diamond_pickaxe', armor: 'iron_chestplate', recent: "Turn 20 [wood for the Nether] FAILED in 30.0s → SkillError: Could not mine any log" }).subgoal, 'wood for the Nether');
  // Not bound there yet: 12 is enough for a mine once the shield is made.
  assert.notEqual(plan({ inv: `${r69}, crafting_table x1, shield x1`, milestone: 'iron_armor', armor: 'iron_chestplate' }).subgoal, 'wood to take down');
  // Next to none (under 8 planks' worth), bound there: to a tree further off too. Recording 77's bot,
  // up a mountain with a stick and no tree in its 16 blocks, went down to its portal and through.
  const r77 = 'diamond_pickaxe x1, iron_sword x1, bow x1, arrow x40, stick x2, crafting_table x1, cooked_mutton x4, cooked_chicken x2, cooked_beef x2, cobbled_deepslate x20';
  const far = 'oak_log (-3300259, 101, 6100470) 36m';
  const iron = 'iron_chestplate iron_leggings iron_boots';
  // As the last thing before the portal: the food, the arrows and the rest first.
  const r = plan({ inv: r77, milestone: 'enter_nether', armor: iron, tree: far });
  assert.equal(r.subgoal, 'wood for the Nether');
  assert.equal(r.code, "return await mineBlock('log', 6);");
  assert.notEqual(plan({ inv: r77, milestone: 'gold_helmet', armor: iron, tree: far }).subgoal, 'wood for the Nether');
  assert.equal(plan({ inv: r77, milestone: 'enter_nether', armor: iron, tree: 'stone (-3300250, 99, 6100437) 6m' }).subgoal, 'wood for the Nether');
  // Two logs' worth with none close, a failed trip, or not bound there: no.
  assert.notEqual(plan({ inv: `${r77}, oak_log x2`, milestone: 'enter_nether', armor: iron, tree: far }).subgoal, 'wood for the Nether');
  assert.notEqual(plan({ inv: r77, milestone: 'enter_nether', armor: iron, tree: far, recent: "Turn 20 [wood for the Nether] FAILED in 30.0s → SkillError: Could not mine any log" }).subgoal, 'wood for the Nether');
  assert.notEqual(plan({ inv: r77, milestone: 'iron_armor', armor: iron, tree: far }).subgoal, 'wood to take down');
});

test('dropped items in a dangerous Nether place: left until geared, then back through the portal (recording 80)', async () => {
  const { setDeathSpot, clearDeathSpot } = await import('../../src/bot/deathSpot.js');
  const { bot, world } = setup();
  const bag: string[] = [];
  bot.inventory = { items: () => bag.map((name) => ({ name, count: 1 })), slots: Array(46).fill(null) };
  setDeathSpot(bot as never, { at: Date.now(), pos: new Vec3(83, 53, -411), dimension: 'the_nether', items: { diamond_pickaxe: 1 }, danger: 'swarmed by 2 wither skeletons and a blaze' });
  const bare = world.describe();
  assert.match(bare, /- At \(83, 53, -411\) in the Nether, a dangerous place \(swarmed by 2 wither skeletons and a blaze\): they do not age[^\n]*Leave them until you have a sword and two pieces of armour/);
  // Not the line the scripted provider walks back to the portal on.
  assert.doesNotMatch(bare, /in the (?:Nether|Overworld); you are in the/);
  const dropped = /# Items you dropped when you died\n[^\n]*/.exec(bare)![0];
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const places = '# Places you know (recall(name) gives {x, y, z, dimension})\n- nether portal (overworld): (-36, 45, 39) in the Overworld, 60 blocks away';
  const p = (bagText: string, armor = '') =>
    `[milestone:blaze_rods]\nTime: day (6000/24000)\nPosition: x=-20 y=64 z=60 (overworld)\nHealth: 20/20  Food: 20/20  Saturation: 4.2\nEquipped: hand=none, offhand=none, armor=${armor}\nInventory (2 kinds): ${bagText}\n\n${dropped}\n\n${places}\n\n# Your learned skills\nNone yet.`;
  assert.notEqual(JSON.parse(demoScript(req(p('stone_pickaxe x1, stone_sword x1, cooked_beef x8')), 8)).subgoal, 'recover items');
  // A sword and two pieces of armour: the usual line, and back through the portal.
  bag.push('iron_sword', 'iron_chestplate', 'golden_helmet');
  const geared = world.describe();
  assert.match(geared, /- At \(83, 53, -411\) in the Nether; you are in the Overworld, so they do not age/);
  clearDeathSpot(bot as never);
});

test('dropped items in a dangerous Overworld place far off: left until geared, then back for them (recording 85)', async () => {
  const { setDeathSpot, clearDeathSpot } = await import('../../src/bot/deathSpot.js');
  const { bot, world } = setup();
  const bag: string[] = [];
  bot.inventory = { items: () => bag.map((name) => ({ name, count: 1 })), slots: Array(46).fill(null) };
  // Slain by zombies from a spawner by its portal; the bot is 900 blocks off, out of their tick range.
  setDeathSpot(bot as never, { at: Date.now(), pos: new Vec3(-463, -36, 916), dimension: 'overworld', items: { iron_sword: 1, iron_chestplate: 1, bow: 1 }, danger: 'zombies from a spawner' });
  const bare = world.describe();
  assert.match(bare, /- At \(-463, -36, 916\), 9\d\d blocks off, a dangerous place \(zombies from a spawner\): they do not age while you are more than about 160 blocks from them[^\n]*Leave them until you have a sword and two pieces of armour/);
  const dropped = (text: string) => /# Items you dropped when you died\n[^\n]*/.exec(text)![0];
  const req = (prompt: string) => ({ system: '', prompt, purpose: 'plan' });
  const p = (text: string, bagText: string) =>
    `[milestone:blaze_rods]\nTime: day (6000/24000)\nPosition: x=100 y=64 z=200 (overworld)\nHealth: 20/20  Food: 20/20  Saturation: 4.2\nEquipped: hand=none, offhand=none, armor=\nInventory (2 kinds): ${bagText}\n\n${dropped(text)}\n\n# Your learned skills\nNone yet.`;
  // No gear: not back to the zombies.
  assert.notEqual(JSON.parse(demoScript(req(p(bare, 'stone_pickaxe x1, cooked_beef x8')), 8)).subgoal, 'recover items');
  // A sword and two pieces of armour: the usual line, and back for them.
  bag.push('iron_sword', 'iron_chestplate', 'golden_helmet');
  const geared = world.describe();
  assert.match(geared, /- At \(-463, -36, 916\), 9\d\d blocks away: about 5 min before they despawn/);
  assert.equal(JSON.parse(demoScript(req(p(geared, 'iron_sword x1, iron_chestplate x1, golden_helmet x1, cooked_beef x8')), 8)).subgoal, 'recover items');
  clearDeathSpot(bot as never);
});
