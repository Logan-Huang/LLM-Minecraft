// A deterministic stand-in for the LLM. It answers each turn with fixed code chosen from the
// current milestone, so the observe → act → check pipeline, the sandbox and the skills can be
// tested against a real server without spending any subscription usage.
//
//   npm start -- --provider scripted
//
// It knows the milestones up to a water bucket; it is a smoke test, not a player. It keeps a skill
// library the way a model should: it saves its crafting steps as learned skills the first time and
// calls them from the library after that.

import type { LLMProvider, LLMRequest, LLMResponse } from './types.js';

export type Script = (req: LLMRequest, callIndex: number) => string;

interface ScriptSkill {
  name: string;
  params: string;
  description: string;
  keywords: string[];
  code: string;
}

/** Not in the End (back from a death there): walk back to the End portal and jump in. */
const BACK_TO_THE_END = [
  `if (!String(bot.game.dimension).includes('end')) {`,
  `  if (findBlocks('end_portal', 6, 1).length) return await enterPortal();`,
  `  if (String(bot.game.dimension).includes('nether')) {`,
  `    if (findBlocks('nether_portal', 48, 1).length) return await enterPortal();`,
  `    const n = recall('nether portal (the_nether)');`,
  `    if (n && typeof n === 'object') return bot.entity.position.distanceTo(n) > 6 ? await travelTo(n.x, n.y, n.z) : await enterPortal();`,
  `  }`,
  `  const p = recall('end portal (overworld)') ?? recall('stronghold portal room');`,
  `  if (p && typeof p === 'object') return await travelTo(p.x, p.y, p.z);`,
  `  throw new Error('Not in the End, and no End portal known');`,
  `}`,
].join('\n');

/**
 * The dimension the bot is in, from the Position line. Not from "(overworld" anywhere in the prompt:
 * the memory lists the portals as "nether portal (overworld)" and "(the_nether)", and in recording 47
 * the bot, in the Nether back at its portal, was sent to "climb to the surface" four times over.
 */
function dimensionOf(prompt: string): string {
  return /^Position: [^\n]*\((overworld|the_nether|the_end)/m.exec(prompt)?.[1] ?? '';
}
const inOverworld = (prompt: string) => dimensionOf(prompt) === 'overworld';

function reply(thought: string, subgoal: string, code: string, skills?: ScriptSkill[]): string {
  return JSON.stringify({ thought, subgoal, code, ...(skills?.length ? { skills } : {}) });
}

/** Is this learned skill listed in the prompt (so it is in the library)? */
export function promptHasSkill(prompt: string, name: string): boolean {
  return prompt.includes(`\n- ${name}(`);
}

/**
 * Call a learned skill, the way a model that keeps a library would: when the prompt lists it, just
 * call it; otherwise send its definition along with the call (it is saved once the call works).
 */
function viaSkill(req: LLMRequest, thought: string, subgoal: string, skill: ScriptSkill, call: string): string {
  const missing = [...(SKILL_DEPS[skill.name] ?? []), skill.name]
    .filter((n) => !promptHasSkill(req.prompt, n))
    .map((n) => (SCRIPT_SKILLS as Record<string, ScriptSkill>)[n]!);
  if (!missing.length) return reply(`${thought} (Using my ${skill.name} skill.)`, subgoal, `return await ${call};`);
  return reply(`${thought} Saving it as a skill for next time.`, subgoal, `return await ${call};`, missing);
}

/** Plain code that calls learned skills: send the ones not in the library yet along with it. */
function replyUsing(req: LLMRequest, thought: string, subgoal: string, code: string, needs: Array<keyof typeof SCRIPT_SKILLS>): string {
  const missing = needs.filter((n) => !promptHasSkill(req.prompt, n)).map((n) => SCRIPT_SKILLS[n] as ScriptSkill);
  return reply(thought, subgoal, code, missing);
}

export const SCRIPT_SKILLS = {
  makeCraftingTable: {
    name: 'makeCraftingTable',
    params: '',
    description: 'Craft a crafting table from planks, making planks from logs first if needed. Needs 1 log or 4 planks.',
    keywords: ['crafting', 'table', 'workbench', 'planks'],
    code: `if (countItem('planks') < 4) await craftItem('planks', 12);\nawait craftItem('crafting_table', 1);\nreturn 'crafting tables: ' + countItem('crafting_table');`,
  },
  craftWoodenPickaxe: {
    name: 'craftWoodenPickaxe',
    params: '',
    description: 'Craft a wooden pickaxe (planks and sticks from logs as needed, at a crafting table). Needs about 2 logs.',
    keywords: ['wooden', 'pickaxe', 'tool', 'wood'],
    code: `if (countItem('planks') < 5) await craftItem('planks', 8);\nif (countItem('stick') < 2) await craftItem('stick', 4);\nawait craftItem('wooden_pickaxe', 1);\nreturn 'wooden pickaxes: ' + countItem('wooden_pickaxe');`,
  },
  craftStoneAxe: {
    name: 'craftStoneAxe',
    params: '',
    description: 'Mine the cobblestone a stone axe needs (with any pickaxe), make sticks, and craft the stone axe.',
    keywords: ['stone', 'axe', 'cobblestone', 'tool', 'wood'],
    code: `const need = 3 - countItem('cobblestone') - countItem('cobbled_deepslate');\nif (need > 0) await mineBlock('stone', need);\nif (countItem('stick') < 2) await craftItem('stick', 4);\nawait craftItem('stone_axe', 1);\nreturn 'stone axes: ' + countItem('stone_axe');`,
  },
  craftStonePickaxe: {
    name: 'craftStonePickaxe',
    params: '',
    description: 'Mine the cobblestone a stone pickaxe needs (with any pickaxe), make sticks, and craft the stone pickaxe.',
    keywords: ['stone', 'pickaxe', 'cobblestone', 'tool'],
    code: `const need = 3 - countItem('cobblestone') - countItem('cobbled_deepslate');\nif (need > 0) await mineBlock('stone', need);\nif (countItem('stick') < 2) await craftItem('stick', 4);\nawait craftItem('stone_pickaxe', 1);\nreturn 'stone pickaxes: ' + countItem('stone_pickaxe');`,
  },
  craftStoneSword: {
    name: 'craftStoneSword',
    params: '',
    description: 'Mine 2 cobblestone if needed and craft a stone sword.',
    keywords: ['stone', 'sword', 'weapon'],
    code: `const need = 2 - countItem('cobblestone') - countItem('cobbled_deepslate');\nif (need > 0) await mineBlock('stone', need);\nif (countItem('stick') < 1) await craftItem('stick', 4);\nawait craftItem('stone_sword', 1);\nreturn 'stone swords: ' + countItem('stone_sword');`,
  },
  makeBed: {
    name: 'makeBed',
    params: '',
    description: 'Take a bed standing nearby, or kill sheep until there are 3 wool of one colour (exploring for sheep if none are near) and craft a bed of that colour.',
    keywords: ['bed', 'wool', 'sheep', 'sleep', 'night'],
    code: [
      `const wool = () => {`,
      `  const m = {};`,
      `  for (const i of bot.inventory.items()) if (i.name.endsWith('_wool')) m[i.name] = (m[i.name] ?? 0) + i.count;`,
      `  return Object.entries(m).sort((a, b) => b[1] - a[1])[0] ?? ['white_wool', 0];`,
      `};`,
      `// A bed standing nearby (a village): take it along.`,
      `if (findBlocks('bed', 32, 1).length) {`,
      `  try { await mineBlock('bed', 1); } catch { /* make one instead */ }`,
      `  if (countItem('bed') > 0) return 'took a bed along; beds: ' + countItem('bed');`,
      `}`,
      `for (let i = 0; i < 4 && wool()[1] < 3; i++) {`,
      `  const me = bot.entity.position;`,
      `  const sheep = bot.nearestEntity((e) => e.name === 'sheep' && e.position.distanceTo(me) < 48);`,
      `  // Back to sheep seen on the way, or a look round.`,
      `  if (!sheep) { await goToSeen('sheep').catch(() => explore('random', 48)); continue; }`,
      `  // Over 16 off, walk up first: attack() looks 20 blocks out, and a sheep 20 to 24 off was`,
      `  // neither walked to nor hit, four times in no time, and the bed was put off.`,
      `  if (sheep.position.distanceTo(me) > 16) {`,
      `    const p = sheep.position;`,
      `    try { await goTo(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); } catch { /* as close as it got */ }`,
      `  }`,
      `  // One sheep out of reach (across water, up a cliff) is no reason to stop: try the next.`,
      `  try { await attack('sheep', 20); } catch (err) { if (/Interrupted|aborted|time left/i.test(String(err))) throw err; }`,
      `}`,
      `const [name, n] = wool();`,
      `if (n < 3) return 'wool so far: ' + n + ' ' + name + ' (a bed needs 3 of one colour)';`,
      `if (countItem('planks') < 3 && countItem('log') === 0) await mineBlock('log', 1);`,
      `await craftItem(name.replace('_wool', '_bed'), 1);`,
      `return 'beds: ' + countItem('bed');`,
    ].join('\n'),
  },
  makeFurnace: {
    name: 'makeFurnace',
    params: '',
    description: 'Mine the 8 cobblestone a furnace needs (as far as time allows) and craft the furnace.',
    keywords: ['furnace', 'cobblestone', 'smelt'],
    code: `const have = countItem('cobblestone') + countItem('cobbled_deepslate');\nif (have < 8) await mineBlock('stone', 8 - have);\nif (countItem('cobblestone') + countItem('cobbled_deepslate') < 8) return 'cobblestone so far: ' + countItem('cobblestone');\nawait craftItem('furnace', 1);\nreturn 'furnaces: ' + countItem('furnace');`,
  },
  huntAndCook: {
    name: 'huntAndCook',
    params: 'cookAt = 2',
    description: 'Collect meat left cooking; hunt the cows, pigs, sheep, chickens or rabbits within 16 blocks, a few in one go (until there are 5 pieces of raw meat), then cook the most of one kind once there are cookAt; animals further off one at a time, trying the next one when one cannot be reached (explores when there are none, or none can be reached).',
    keywords: ['food', 'hunt', 'cook', 'meat', 'animal', 'beef', 'porkchop'],
    code: `const raw = ['beef', 'porkchop', 'mutton', 'chicken', 'rabbit'];\nconst animals = ['cow', 'pig', 'sheep', 'chicken', 'rabbit', 'mooshroom'];\nconst t0 = Date.now();\nconst rawCarried = () => raw.reduce((n, r) => n + countItem(r), 0);\nconst near = (d) => {\n  const me = bot.entity.position;\n  return Object.values(bot.entities)\n    .filter((e) => animals.includes(e.name) && e.position.distanceTo(me) < d)\n    .sort((a, b) => a.position.distanceTo(me) - b.position.distanceTo(me));\n};\n// Meat left cooking last time (a big batch can outlast one action): take it out first.\nfor (const r of raw) if (inFurnace(r) > 0) return await smeltItem(r, 'auto', 0);\n// One across water or up a cliff may not be reachable: try the next kind, as a player would, then\n// look elsewhere (recording 41 went after the same three chickens for seven minutes, one at a time).\nconst unreachable = new Set();\nconst huntOne = async (within) => {\n  for (const target of near(within).filter((e) => !unreachable.has(e.name)).slice(0, 3)) {\n    if (!bot.entities[target.id] || unreachable.has(target.name)) continue;\n    if (target.position.distanceTo(bot.entity.position) > 20) {\n      const p = target.position;\n      try { await goTo(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)); } catch { /* as close as it got */ }\n    }\n    if (!bot.entities[target.id] || target.position.distanceTo(bot.entity.position) > 28) continue;\n    // Every one of its kind passed over (no way to get to them): the next kind.\n    try {\n      const r = await attack(target.name, 25);\n      if (!/Could not get within reach/.test(r)) return r;\n    } catch (e) { if (!/passed over/.test(String(e && e.message))) throw e; }\n    unreachable.add(target.name);\n  }\n  return '';\n};\n// The animals close by first, a few in one go, then one furnace for the lot, as a player\n// does: recording 76's bot killed one a turn and put a furnace down for every two pieces (9 turns\n// and four furnaces for five animals). Up to 5 pieces: more than one furnace cooks in a turn.\nconst killed = [];\nwhile (rawCarried() < 5 && Date.now() - t0 < 30000 && near(16).some((e) => !unreachable.has(e.name))) {\n  let r = '';\n  try { r = await huntOne(16); } catch (e) { if (!killed.length) throw e; break; }\n  if (!r) break;\n  killed.push(r.replace(/^Killed /, '').replace(/ \\(.*$/, ''));\n}\nconst kills = killed.length ? 'Killed ' + killed.join(', ') : '';\n// Cook the most there is of one kind, if it can be done in this turn's time (10 s a piece).\nconst kind = raw.filter((r) => countItem(r) >= cookAt).sort((a, b) => countItem(b) - countItem(a))[0];\nif (kind && (!killed.length || Date.now() - t0 + 10000 * countItem(kind) < 40000)) {\n  const done = await smeltItem(kind, 'auto', countItem(kind));\n  return kills ? kills + '; ' + done : done;\n}\nif (kills) return kills + ' (raw meat now ' + rawCarried() + ', to cook next)';\nif (!near(64).length) {\n  for (const r of raw) if (countItem(r) > 0) return await smeltItem(r, 'auto', countItem(r));\n  // Back to animals seen on the way, before a random look round.\n  try { return await goToSeen('food'); } catch { /* none seen lately */ }\n  await explore('random', 64);\n  return 'no animals in sight; explored';\n}\nconst r = await huntOne(64);\nif (r) return r;\nawait explore('random', 64);\nreturn 'could not get to the animals in sight; explored';`,
  },
  makeTorches: {
    name: 'makeTorches',
    params: 'count = 8',
    description: 'Mine coal ore if needed and craft torches (1 coal + 1 stick = 4 torches); with no coal in sight, charcoal from logs in a furnace instead.',
    keywords: ['torch', 'coal', 'charcoal', 'light'],
    code: `const coalNeeded = Math.ceil((count - countItem('torch')) / 4);\nif (coalNeeded <= 0) return 'torches: ' + countItem('torch');\nconst logs = () => bot.inventory.items().filter((i) => /_log$/.test(i.name)).sort((a, b) => b.count - a.count);\nconst logCount = () => logs().reduce((n, i) => n + i.count, 0);\n// Charcoal left cooking last time (10 s a log): take it out first.\nfor (const k of ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak']) {\n  if (countItem('coal') < coalNeeded && inFurnace(k + '_log') > 0) await smeltItem(k + '_log', 'auto', 0);\n}\nif (countItem('coal') < coalNeeded) {\n  try {\n    await mineBlock('coal', coalNeeded - countItem('coal'));\n  } catch (e) {\n    // No coal in sight (none shows in the hillsides here): charcoal, a log in the furnace for each, as a\n    // player does. Side run 16's bot explored 22 times in 6 minutes for coal it could see none of.\n    if (!/No coal\\b/.test(String(e && e.message))) throw e;\n    const short = coalNeeded - countItem('coal');\n    if (logCount() < short + 1) await mineBlock('log', short + 1 - logCount()).catch(() => { throw e; });\n    // Planks to burn first, so the logs to cook stay logs.\n    if (countItem('planks') < 2 && logCount() > short) await craftItem('planks', 4);\n    const kind = logs()[0];\n    if (!kind) throw e;\n    await smeltItem(kind.name, 'auto', Math.min(short, kind.count));\n  }\n}\nif (countItem('stick') < coalNeeded) await craftItem('stick', 4);\nawait craftItem('torch', Math.min(count, countItem('coal') * 4));\nreturn 'torches: ' + countItem('torch');`,
  },
  getIronIngots: {
    name: 'getIronIngots',
    params: 'n',
    description: 'Make sure there are n iron ingots: mine iron ore (stone pickaxe or better) and smelt the raw iron. Throws if it runs out of time first.',
    keywords: ['iron', 'ingot', 'ore', 'smelt', 'raw'],
    code: `if (countItem('iron_ingot') >= n) return countItem('iron_ingot');\n// Raw iron left cooking last time (10 s an ingot outlasts one action): collect it before mining more.\nif (inFurnace('raw_iron') > 0) await smeltItem('raw_iron', 'auto', 0);\nif (countItem('iron_ingot') >= n) return countItem('iron_ingot');\nconst missing = n - countItem('iron_ingot') - countItem('raw_iron') - inFurnace('raw_iron');\n// None in sight high up in the rock: down to y 16 first, where iron is common, as a player does\n// (recording 89's bot branch-mined at y 64 for three calls with none showing, wearing out its pickaxe).\nif (missing > 0 && bot.entity.position.y > 40 && /overworld/.test(String(bot.game.dimension)) && underRock() && !inSight('iron', 48)) await digDown(16);\n// Deep in the deepslate, under y -24, iron comes only in small veins, several times rarer than at\n// y 16: up toward y 16 first, as a player does (recording 89's bot branch-mined 96 blocks at y -50\n// for a bucket's iron with none showing).\nif (missing > 0 && bot.entity.position.y < -24 && /overworld/.test(String(bot.game.dimension)) && !inSight('iron', 48)) await climbUp(16);\nif (missing > 0) await mineBlock('iron', missing);\n// Fuel for the furnace: coal close by before the wood (burnt, it left no planks for sticks), else logs.\nif (countItem('raw_iron') > 0 && countItem('coal') + countItem('charcoal') === 0) {\n  if (inSight('coal_ore', 24)) await mineBlock('coal_ore', 2).catch(() => {});\n  else if (countItem('planks') + 4 * countItem('log') <= 2) {\n    // The last 2 planks stay for sticks, unburnt. Under rock, coal before logs: mineBlock branch-mines\n    // for it, and the trees are up at the surface (recording 88's bot, under a hill's rock\n    // with 2 planks, went for logs it could not reach for 9 turns).\n    if (underRock()) await mineBlock('coal', 2).catch(() => {});\n    if (countItem('coal') === 0) await mineBlock('log', 2).catch(() => {});\n  }\n}\n// Nothing to cut here (deep underground): smeltItem burns a spare wooden tool or lava bucket, or says what it lacks.\nif (countItem('raw_iron') > 0) await smeltItem('raw_iron', 'auto', Math.max(0, Math.min(countItem('raw_iron'), n - countItem('iron_ingot') - inFurnace('raw_iron'))));\nif (countItem('iron_ingot') < n) throw new Error('iron ingots so far: ' + countItem('iron_ingot') + ' of ' + n + ' (raw iron ' + countItem('raw_iron') + ', ' + inFurnace('raw_iron') + ' more in the furnace)');\nreturn countItem('iron_ingot');`,
  },
  makeIronPickaxe: {
    name: 'makeIronPickaxe',
    params: '',
    description: 'Get 3 iron ingots (getIronIngots) and craft an iron pickaxe.',
    keywords: ['iron', 'pickaxe', 'tool'],
    code: `await getIronIngots(3);\nif (countItem('stick') < 2) await craftItem('stick', 4);\nawait craftItem('iron_pickaxe', 1);\nreturn 'iron pickaxes: ' + countItem('iron_pickaxe');`,
  },
  makeIronArmor: {
    name: 'makeIronArmor',
    params: '',
    description: 'Craft and wear an iron chestplate (8 ingots), craft a shield (1 ingot, 6 planks) and hold it in the off-hand, and an iron sword (2 ingots) if the best sword is stone.',
    keywords: ['iron', 'armor', 'armour', 'chestplate', 'shield'],
    code: `const worn = bot.inventory.slots[6]?.name;\nif (worn !== 'iron_chestplate' && countItem('iron_chestplate') === 0) {\n  await getIronIngots(8);\n  await craftItem('iron_chestplate', 1);\n}\nawait equipBest('armor');\nif (countItem('shield') === 0) {\n  await getIronIngots(1);\n  if (countItem('planks') < 6) {\n    // A log short (run 15 failed on 'need 2, have 1' for seven turns): cut one first.\n    const logs = Math.ceil((6 - countItem('planks')) / 4);\n    if (countItem('log') < logs) await mineBlock('log', logs - countItem('log'));\n    await craftItem('planks', 6 - countItem('planks'));\n  }\n  await craftItem('shield', 1);\n}\nawait equipBest('shield');\n// A stone sword down a mine among skeletons and zombies: one bot died that way with iron to spare.\nif (countItem('iron_sword') + countItem('diamond_sword') + countItem('netherite_sword') === 0) {\n  await getIronIngots(2);\n  if (countItem('stick') < 1) await craftItem('stick', 4);\n  await craftItem('iron_sword', 1);\n}\nawait equipBest('weapon');\nreturn 'chest: ' + bot.inventory.slots[6]?.name + ', shields: ' + countItem('shield') + ', swords: ' + bot.inventory.items().filter((i) => i.name.endsWith('_sword')).map((i) => i.name).join(', ');`,
  },
  makeIronSword: {
    name: 'makeIronSword',
    params: '',
    description: 'Get 2 iron ingots (getIronIngots) and craft an iron sword, and hold the best weapon.',
    keywords: ['iron', 'sword', 'weapon'],
    code: `await getIronIngots(2);\nif (countItem('stick') < 1) await craftItem('stick', 4);\nawait craftItem('iron_sword', 1);\nawait equipBest('weapon');\nreturn 'swords: ' + bot.inventory.items().filter((i) => i.name.endsWith('_sword')).map((i) => i.name).join(', ');`,
  },
  makeIronLegsBoots: {
    name: 'makeIronLegsBoots',
    params: '',
    description: 'Craft and wear iron leggings (7 ingots) and iron boots (4 ingots), whichever are not worn or carried yet.',
    keywords: ['iron', 'armor', 'armour', 'leggings', 'boots'],
    // The iron for both at once (one dig, one furnace load), and on running out of time the leggings
    // made from what is smelted so far, so the work stays done: recording 56's three calls each dug for
    // the leggings' 7 and ran out of time with iron still cooking, and it went to the Nether in a
    // chestplate with 4 ingots and 3 raw iron in its bag.
    code: `const want = [['iron_leggings', 7, 7], ['iron_boots', 8, 4]].filter(([piece, slot]) => !(bot.inventory.slots[slot]?.name === piece || countItem(piece) > 0));\nconst need = want.reduce((n, w) => n + w[2], 0);\ntry {\n  if (need > 0) await getIronIngots(need);\n} catch (e) {\n  for (const [piece, , n] of want) if (countItem('iron_ingot') >= n) await craftItem(piece, 1);\n  await equipBest('armor');\n  throw e;\n}\nfor (const [piece] of want) await craftItem(piece, 1);\nawait equipBest('armor');\nreturn 'armour: ' + [5, 6, 7, 8].map((s) => bot.inventory.slots[s]?.name ?? 'none').join(', ');`,
  },
  makeWaterBucket: {
    name: 'makeWaterBucket',
    params: '',
    description: 'Craft a bucket from 3 iron ingots if needed and fill it with water.',
    keywords: ['bucket', 'water', 'iron'],
    code: `if (countItem('bucket') === 0 && countItem('water_bucket') === 0) {\n  await getIronIngots(3);\n  await craftItem('bucket', 1);\n}\nif (countItem('water_bucket') === 0) await fillBucket('water');\nreturn 'water buckets: ' + countItem('water_bucket');`,
  },
  makeGoldHelmet: {
    name: 'makeGoldHelmet',
    params: '',
    description: 'Mine gold ore, smelt 5 gold ingots, craft a golden helmet and wear it (piglins leave a player in gold alone).',
    keywords: ['gold', 'helmet', 'piglin', 'nether', 'armor', 'armour'],
    code: `if (countItem('golden_helmet') === 0) {\n  // Raw gold left cooking last time: collect it before mining more.\n  if (inFurnace('raw_gold') > 0) await smeltItem('raw_gold', 'auto', 0);\n  // Gold nuggets picked up on the way (the Nether's gold ore, a zombified piglin's drop): nine to an ingot.\n  const fromNuggets = Math.min(Math.floor(countItem('gold_nugget') / 9), 5 - countItem('gold_ingot'));\n  if (fromNuggets > 0) await craftItem('gold_ingot', fromNuggets);\n  const missing = 5 - countItem('gold_ingot') - countItem('raw_gold') - inFurnace('raw_gold');\n  // In the Nether its gold ore gives nuggets a few at a time, and the gold is not mined there.\n  if (missing > 0 && /nether/.test(String(bot.game.dimension))) throw new Error('gold for a helmet: ' + (5 - missing) + ' of 5 ingots carried, counting nuggets nine to one; the rest is mined in the Overworld');\n  if (missing > 0) {\n    // Gold ore drops nothing to less than an iron pickaxe: one lost in a death is made again first.\n    if (['iron_pickaxe', 'diamond_pickaxe', 'netherite_pickaxe'].every((n) => countItem(n) === 0)) {\n      await getIronIngots(3);\n      if (countItem('stick') < 2) await craftItem('stick', 4);\n      await craftItem('iron_pickaxe', 1);\n    }\n    // None in sight: to around y -16, where gold is most common, down from higher up (back on the\n    // surface after a death), up from the lava level by the deep dark, where it is rare and every\n    // branch mine runs into lava or sculk. Side run 18's bot, 17 blocks or more from its portal at\n    // y -55, walked back to the portal each call and branch-mined the same tunnel east from it, four\n    // calls, none showing, and went into the Nether bare-headed.\n    if (!inSight('gold', 48)) {\n      if (bot.entity.position.y > -8) await digDown(-16);\n      else if (bot.entity.position.y < -40) await climbUp(-16);\n    }\n    await mineBlock('gold', missing);\n  }\n  if (countItem('raw_gold') > 0 && countItem('coal') + countItem('charcoal') === 0 && inSight('coal_ore', 24)) await mineBlock('coal_ore', 2).catch(() => {});\n  const cook = Math.min(countItem('raw_gold'), 5 - countItem('gold_ingot') - inFurnace('raw_gold'));\n  if (cook > 0) await smeltItem('raw_gold', 'auto', cook);\n  if (countItem('gold_ingot') < 5) throw new Error('gold ingots so far: ' + countItem('gold_ingot') + ' of 5 (raw gold ' + countItem('raw_gold') + ', ' + inFurnace('raw_gold') + ' more in the furnace)');\n  await craftItem('golden_helmet', 1);\n}\nconst helmet = bot.inventory.items().find((i) => i.name === 'golden_helmet');\nif (helmet) await bot.equip(helmet, 'head');\nreturn 'head: ' + bot.inventory.slots[5]?.name;`,
  },
} satisfies Record<string, ScriptSkill>;

/** Skills a scripted skill calls; sent along with it when they aren't in the library yet. */
const SKILL_DEPS: Record<string, string[]> = {
  makeIronPickaxe: ['getIronIngots'],
  makeIronArmor: ['getIronIngots'],
  makeIronLegsBoots: ['getIronIngots'],
  makeGoldHelmet: ['getIronIngots'],
  makeWaterBucket: ['getIronIngots'],
  makeIronSword: ['getIronIngots'],
};

/** From nothing (or a wooden pickaxe) to a stone pickaxe: logs, a wooden one, cobblestone. */
const REMAKE_PICKAXE = [
  `const hasPick = ['wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe'].some((p) => countItem(p) > 0);`,
  `const planks = (hasPick ? 0 : 3) + (countItem('stick') < (hasPick ? 2 : 4) ? 2 : 0);`,
  `if (countItem('log') * 4 + countItem('planks') < planks) await mineBlock('log', 2);`,
  // A wooden pickaxe cannot mine iron: use it to get the cobblestone for a stone one.
  `if (!hasPick) await craftItem('wooden_pickaxe', 1);`,
  `const need = 3 - countItem('cobblestone') - countItem('cobbled_deepslate');`,
  `if (need > 0) await mineBlock('stone', need);`,
  `if (countItem('stick') < 2) await craftItem('stick', 4);`,
  `return await craftItem('stone_pickaxe', 1);`,
].join('\n');

/** A nether portal from scratch: obsidian cast with two buckets, a flint and steel, the frame. */
const BUILD_PORTAL = [
  `if (countItem('obsidian') < 10) {`,
  `  if (countItem('bucket') + countItem('water_bucket') + countItem('lava_bucket') < 2) {`,
  `    await getIronIngots(3);`,
  `    await craftItem('bucket', 1);`,
  `  }`,
  `  if (countItem('water_bucket') === 0) await fillBucket('water');`,
  `  if (findBlocks('lava', 64, 1).length === 0 && bot.entity.position.y > -45) return await digDown(-54);`,
  `  return await makeObsidian(10);`,
  `}`,
  `if (countItem('flint_and_steel') === 0) {`,
  `  if (countItem('iron_ingot') < 1) await getIronIngots(1);`,
  `  return await makeFlintAndSteel();`,
  `}`,
  `return await buildNetherPortal();`,
].join('\n');

/** The saved place `name` in the Nether is marked walked over in the prompt (see WorldMemory.describe). */
function walkedOverPlace(prompt: string, name: string): boolean {
  return new RegExp(`^- ${name}: \\([^\\n]*\\) in the Nether[^\\n]*; walked over`, 'm').test(prompt);
}

/** Blazes seen in the Nether, saved, and not walked over since (see WorldMemory.noteBlazes). */
function blazesSeenToGoBackTo(prompt: string): boolean {
  return /^- blazes seen: \([^\n]*\) in the Nether/m.test(prompt) && !walkedOverPlace(prompt, 'blazes seen');
}

const BACK_TO_BLAZES = [
  `const p = recall('blazes seen');`,
  `if (p && typeof p === 'object' && p.dimension === 'the_nether') return await travelTo(p.x, p.y, p.z);`,
  `return await findFortress();`,
].join('\n');

/**
 * Gold to spare (ingots carried, a gold piece worn) and piglins in plain sight, in the Nether: trade it,
 * as a player passing piglins does. One ingot in 47 brings back 2 to 4 ender pearls (one pearl per 16 ingots); others string, fire
 * resistance, spectral arrows, obsidian. Piglins the bot could not get to are left be for 5 minutes
 * (see barter.ts), so this does not take a turn each time one stands across a lava sea.
 */
export const BARTER = [
  `// Gold to spare and piglins in sight: trade it (pearls now and then, string, fire resistance).`,
  `if (/nether/.test(String(bot.game.dimension)) && bot.health >= 14 && countItem('gold_ingot') > 0 && [5, 6, 7, 8].some((i) => /^golden_/.test(bot.inventory.slots[i]?.name ?? '')) && piglinsToTrade(16).length) {`,
  `  const traded = await barterWithPiglins(16).catch(() => '');`,
  `  if (traded) return traded;`,
  `}`,
].join('\n');

export const demoScript: Script = (req, callIndex) => {
  // Five actions running (all the prompt shows) that each failed at once: the rules are going round
  // between plans that can't start here (run 18: a pickaxe with no table, and a climb under gravel,
  // in turn, 200 times in 3 minutes). A player would go somewhere else first: on along a tunnel
  // underground, a walk up top. Another way each time.
  const recent = /# Recent actions[^\n]*\n([\s\S]*?)(?:\n\n# |\nLAST ACTION|\nIts log|$)/.exec(req.prompt)?.[1] ?? '';
  const last5 = recent.trim().split('\n').filter((l) => /^Turn \d+ \[/.test(l)).slice(-5);
  if (last5.length === 5 && last5.every((l) => /\] FAILED in [0-2]\.\ds/.test(l))) {
    const y = Number(/Position: x=[-\d.]+ y=(-?[\d.]+)/.exec(req.prompt)?.[1] ?? 64);
    const way = ['north', 'east', 'south', 'west'][callIndex % 4];
    if (inOverworld(req.prompt) && y < 45) return reply(`Every plan fails at once down here: tunnel on ${way} and try again from there.`, 'tunnel on', `return await tunnel('${way}', 10);`);
    return reply('Every plan fails at once here: move somewhere new, then try again.', 'move on', `return await explore('${way}', 32);`);
  }
  const out = demoRules(req, callIndex);
  // Asked to rethink a subgoal, a rule that answers with that subgoal again only repeats what just
  // failed (a worn iron pickaxe remade with no planks for sticks failed 750 times in 10 minutes,
  // 268 of them with a rethink asked for). A plain model would try something else: go somewhere new.
  const again = /^# Rethink required\nYour last \d+ attempts at "([^"]+)"/m.exec(req.prompt)?.[1];
  if (again === undefined || (JSON.parse(out) as { subgoal?: string }).subgoal !== again) return out;
  const posY = Number(/Position: x=[-\d.]+ y=(-?[\d.]+)/.exec(req.prompt)?.[1] ?? 64);
  if (inOverworld(req.prompt) && posY < 45) return reply(`"${again}" keeps failing down here: back up to the surface, then try again.`, 'climb to the surface', `return await climbUp(64);`);
  return reply(`"${again}" keeps failing here: move somewhere new, then try again.`, 'move on', `return await explore('random', 32);`);
};

/** Hunger points of the food in an inventory line ("cooked_beef x3, bread x2"); raw chicken left out. */
const FOOD_POINTS: Record<string, number> = {
  cooked_beef: 8, cooked_porkchop: 8, pumpkin_pie: 8, rabbit_stew: 10, cooked_mutton: 6, cooked_chicken: 6, cooked_salmon: 6,
  golden_carrot: 6, mushroom_stew: 6, beetroot_soup: 6, cooked_cod: 5, cooked_rabbit: 5, bread: 5, baked_potato: 5, apple: 4,
  carrot: 3, beef: 3, porkchop: 3, rabbit: 3, mutton: 2, cod: 2, salmon: 2, sweet_berries: 2, glow_berries: 2, melon_slice: 2,
  cookie: 2, potato: 1, beetroot: 1, dried_kelp: 1,
};
/**
 * In the Nether, under WAY_BACK_FOOD food points carried and over WAY_BACK_FAR blocks (xz) from the
 * portal: back for food then, at any health (see "back for food").
 */
export const WAY_BACK_FOOD = 16;
/**
 * The food points that send the bot back from `dist` blocks (xz) off its portal: WAY_BACK_FOOD, and
 * one more for each 16 blocks past WAY_BACK_FAR, 48 at most. One turn's window fights at a spawner can
 * eat 18 (each costs the bot health that food brings back): recording 81's bot began a turn 545 blocks
 * from its portal with 21 points and ended it with only raw chicken, walled in on its own bridge at 13
 * health with no food that would heal it and 9 to 16 blazes about, and stayed there.
 */
export function wayBackFood(dist: number): number {
  return Math.min(48, WAY_BACK_FOOD + Math.max(0, Math.floor((dist - WAY_BACK_FAR) / 16)));
}
/** Food points to stock before the Nether while animals are about: a stack and a half of cooked meat's worth. */
export const NETHER_FOOD = 96;
export const WAY_BACK_FAR = 64;
/** Wood to carry into the Nether, in planks' worth: the sticks for many pickaxes, and planks to spare. */
export const NETHER_WOOD = 24;

/** The nearest food animal the prompt's "# Animals seen lately" list holds, in blocks (none: undefined). */
export function nearestFoodSeen(prompt: string): number | undefined {
  const list = /# Animals seen lately[^\n]*\n((?:- [^\n]*(?:\n|$))*)/.exec(prompt)?.[1];
  if (!list) return undefined;
  let best: number | undefined;
  for (const m of list.matchAll(/^- (?:a|\d+) (?:cow|pig|sheep|chicken|rabbit|mooshroom)s? at \([^)]*\), (\d+) blocks away/gm)) {
    const d = Number(m[1]);
    if (best === undefined || d < best) best = d;
  }
  return best;
}

export function foodPointsCarried(inventory: string): number {
  let n = 0;
  for (const m of inventory.matchAll(/\b([a-z_]+) x(\d+)/g)) n += (FOOD_POINTS[m[1]!] ?? 0) * Number(m[2]);
  return n;
}
/** The same, of the items themselves (see foodPointsCarried). */
export function foodPointsOfItems(items: Array<{ name: string; count: number }>): number {
  return items.reduce((n, i) => n + (FOOD_POINTS[i.name] ?? 0) * i.count, 0);
}

/**
 * The raw meat worth cooking first in an inventory line, if any: of the kinds with 3 or more (a
 * batch worth a turn at the furnace), the one that fills most (beef and pork first); with none that
 * many, the biggest pile. Recording 87's bot carried 2 raw mutton and 4 raw chicken, a furnace and
 * coal down by its portal: the mutton came first by kind, was too few to cook, and the chicken went
 * into the Nether raw.
 */
const RAW_MEAT = ['beef', 'porkchop', 'mutton', 'chicken', 'salmon', 'rabbit', 'cod'];
export function rawMeatCarried(inventory: string): { name: string; count: number } | undefined {
  const counts = new Map<string, number>();
  for (const m of inventory.matchAll(/\b([a-z_]+) x(\d+)/g)) counts.set(m[1]!, (counts.get(m[1]!) ?? 0) + Number(m[2]));
  const most = Math.max(0, ...RAW_MEAT.map((r) => counts.get(r) ?? 0));
  if (most === 0) return undefined;
  const name = RAW_MEAT.find((r) => (counts.get(r) ?? 0) >= Math.min(3, most))!;
  return { name, count: counts.get(name)! };
}

/** Fuel smeltItem('auto') would burn: coal, charcoal, planks or logs (never blaze rods). */
/** Cobblestone and its like (what a stone tool or furnace is made of) in an inventory line. */
export function stoneCarried(inventory: string): number {
  let n = 0;
  for (const m of inventory.matchAll(/\b(?:cobblestone|cobbled_deepslate) x(\d+)/g)) n += Number(m[1]);
  return n;
}

/** Raw iron and iron ingots in the bag, from the prompt's Inventory line. */
export function ironCarried(inventory: string): number {
  let n = 0;
  for (const m of inventory.matchAll(/\b(?:raw_iron|iron_ingot) x(\d+)/g)) n += Number(m[1]);
  return n;
}

export function fuelCarried(inventory: string): boolean {
  return /\b(?:coal|charcoal|coal_block|[a-z_]+_planks|[a-z_]+_(?:log|stem)) x\d/.test(inventory);
}

/** The failure a since-interrupted action was putting right: up to two interruptions back. */
export function failureBeforeInterruption(prompt: string): string {
  const recent = /# Recent actions[^\n]*\n([\s\S]*?)(?:\n\n# |\nLAST ACTION|\nIts log|$)/.exec(prompt)?.[1] ?? '';
  const lines = recent.trim().split('\n').filter((l) => /^Turn \d+ \[/.test(l));
  for (let i = lines.length - 1, cut = 0; i >= 0 && cut <= 2; i--, cut++) {
    // A night slept through changes nothing it was short of: recording 53 went back to crafting
    // sticks with no wood after a sleep, and failed on it once more before going for logs.
    if (/\] INTERRUPTED after |^Turn \d+ \[sleep\] OK /.test(lines[i]!)) continue;
    if (cut === 0) return '';
    return /\] FAILED in [\d.]+s → (.*?)(?: \| inventory: [^|]*)?$/.exec(lines[i]!)?.[1] ?? '';
  }
  return '';
}

const demoRules: Script = (req, callIndex) => {
  const milestone = /\[milestone:([a-z0-9_]+)\]/.exec(req.prompt)?.[1] ?? 'unknown';
  // A reflex cut the last action short (a fight, a flee): what it was put right goes on, as a
  // player picks up where they left off. Run 17 went for its furnace three times after a death, cut
  // short by a zombie each time, and each next turn went back to cooking with no furnace.
  const lastFailure = /LAST ACTION FAILED: ([^\n]*)/.exec(req.prompt)?.[1] ?? failureBeforeInterruption(req.prompt);
  // A plain model would move somewhere else when nothing is in range or mining keeps failing; not
  // when the skill says it is on its way and to call it again. Recording 83's bot, 9 blocks from cave
  // water with "call fillBucket('water') again to go on" (a walk before it had "took longer"), explored
  // instead and climbed 54 blocks out of the ground.
  // Not a bed with no room for it: that is about flat ground, not about what is in range (side run
  // 17's "no spot within 12 blocks with room for a bed" sent it exploring for iron 45 blocks off,
  // with 6 raw iron in its bag and 2 more in its furnace).
  const nothingNearby =
    /No .+ (?:within|found)|gave up|took longer|timed out|could not be reached|explore to find more/i.test(lastFailure) &&
    !/\bagain to go on\b/.test(lastFailure) && !/Could not place the bed/.test(lastFailure);
  const S = SCRIPT_SKILLS;

  // A warden: no gear a player makes beats it, and its boom reaches through rock. Up out of the deep
  // dark and well away, then on with the work there (run 16 went back to the same lava four times in
  // a minute and died to it, with its diamond pickaxe and armour).
  if (/warden/i.test(lastFailure)) {
    return reply('A warden: nothing I can make beats it. Up out of the deep dark and well away, then work somewhere else.', 'leave the warden', `return await explore('random', 64);`);
  }

  // After a death, go back for the dropped items first, as a player would.
  const since = /# Since your last turn\n([\s\S]*?)\n\n# /.exec(req.prompt)?.[1] ?? '';
  const recentActions = /# Recent actions[^\n]*\n([\s\S]*?)(?:\n\n# |\nLAST ACTION|\nIts log|$)/.exec(req.prompt)?.[1] ?? '';
  const lastAction = recentActions.trim().split('\n').at(-1) ?? '';
  // Badly hurt at night in the Overworld: hole up and heal first, as a player does, before anything
  // that walks among the monsters, going back for dropped items included (at 8 health two hits from a
  // zombie, or a creeper's blast, kill). Health only comes back with food 18 or more: not with less
  // and nothing to eat. Not again when the last try found nowhere to dig in or the hole did not hold.
  {
    const hp = Number(/Health: ([\d.]+)\/20/.exec(req.prompt)?.[1] ?? 20);
    const foodNow = Number(/Food: (\d+)\/20/.exec(req.prompt)?.[1] ?? 20);
    const tickNow = Number(/Time: \w+ \((\d+)\/24000\)/.exec(req.prompt)?.[1] ?? 0);
    const bag = /Inventory \([^)]*\): ([^\n]*)/.exec(req.prompt)?.[1] ?? '';
    const canHeal = foodNow >= 18 || foodPointsCarried(bag) > 0 || /\brotten_flesh x/.test(bag);
    const hideFailed =
      /hideAndHeal|No spot to dig in|nothing to eat/i.test(lastFailure) ||
      /Hid in a covered hole[^\n]*(could not dig in|came out of the shelter|the bot died)/.test(since) ||
      recentActions.trim().split('\n').slice(-3).some((l) => /\[hide and heal\] FAILED/.test(l));
    if (hp <= 8 && tickNow >= 13000 && tickNow <= 22800 && inOverworld(req.prompt) && canHeal && !hideFailed) {
      return reply(
        `Health ${Math.round(hp)}/20 at night with monsters about: dig in and heal before walking anywhere.`,
        'hide and heal',
        `return await hideAndHeal(14);`,
      );
    }
    // No way to heal (food under 18, nothing to eat): the night waited out in a hole all the same,
    // before going up for food or anywhere among the monsters, as a player at one heart stays put
    // till morning. Recording 76's bot came back from the Nether at 1 health with food 13 and nothing
    // to eat, at night, climbed from its portal at y 23 to the surface for food, and a spider killed it
    // there in 33 s, its diamond pickaxe, bow, arrows and iron gear dropped 356 blocks from its spawn.
    const waitFailed =
      /No spot to dig in|waitOutNight|no need to wait/i.test(lastFailure) ||
      /Waited out the night[^\n]*(could not dig in|came out of the shelter)/.test(since) ||
      recentActions.trim().split('\n').slice(-4).filter((l) => /Stopping for the night/.test(l)).length >= 2;
    if (hp <= 8 && tickNow >= 13000 && tickNow <= 22800 && inOverworld(req.prompt) && !canHeal && !waitFailed) {
      return reply(
        `Health ${Math.round(hp)}/20 at night with nothing to eat, too hungry to heal: dig in and wait for morning before going anywhere among the monsters.`,
        'wait out the night',
        `return await waitOutNight();`,
      );
    }
  }
  // Badly hurt in the Nether with nothing to eat and too hungry to heal: back through the portal for
  // food first (the back-for-food rule below), not on to the items, which do not age while the bot is
  // away from them. Health does not come back there on food under 18, and there is nothing to hunt.
  // Recording 75's bot, at 5 health, food 16 and nothing to eat, walked on toward the spot where a
  // blaze had killed it, and a blaze killed it again 8 blocks from it (155:18). Not when the way back
  // to the portal failed twice: then the items, as before.
  const hurtNoHealNether = (() => {
    const hp = Number(/Health: ([\d.]+)\/20/.exec(req.prompt)?.[1] ?? 20);
    const foodNow = Number(/Food: (\d+)\/20/.exec(req.prompt)?.[1] ?? 20);
    const bag = /Inventory \([^)]*\): ([^\n]*)/.exec(req.prompt)?.[1] ?? '';
    const portalKnown = /^- nether portal \(the_nether\):/m.test(req.prompt);
    const backFailed = recentActions.trim().split('\n').slice(-6).filter((l) => /\[back for food\] FAILED/.test(l)).length >= 2;
    return dimensionOf(req.prompt) === 'the_nether' && hp <= 10 && foodNow < 18 && foodPointsCarried(bag) === 0 && !/\brotten_flesh x/.test(bag) && portalKnown && !backFailed;
  })();
  if (!hurtNoHealNether && (/recoverItems\(\) walks back/.test(since) || /recoverItems\(\) again/.test(lastAction))) {
    return reply('I died with items on me: go back for them before they despawn.', 'recover items', `return await recoverItems();`);
  }
  // Still lying there in this world, with time left: back for them while they last, whatever cut the
  // last try short, unless the last two tries both failed. Recording 42's bot, its diamond pickaxe
  // and iron gear 26 blocks under the ground, tried once ("Could not find a way to the death spot"),
  // then got logs and waited out the night while they despawned.
  const dropsHere = /# Items you dropped when you died\n- At [^\n]*blocks away: about \d+ min/.test(req.prompt);
  const recoverFails = recentActions.trim().split('\n').slice(-2).filter((l) => /\[recover items\] FAILED/.test(l)).length;
  if (dropsHere && recoverFails < 2 && !hurtNoHealNether && !/too late|too far|left them|stay there|nothing to fetch|no recent death/i.test(lastFailure)) {
    return reply('My things still lie where I died, with time left before they despawn: back for them first.', 'recover items', `return await recoverItems();`);
  }

  // Lost every pickaxe (a death far from the items): a player starts over with wood.
  const inventory = /Inventory \([^)]*\): ([^\n]*)/.exec(req.prompt)?.[1] ?? '';
  const noPickaxe = !/_pickaxe x/.test(inventory);

  // Night in the Overworld with a bed: sleep through it, as a player would, rather than fight in the
  // dark (unless the last try failed: monsters close, so do something else for a turn first).
  const tick = Number(/Time: \w+ \((\d+)\/24000\)/.exec(req.prompt)?.[1] ?? 0);
  const bedHere = /_bed x/.test(inventory) || /Blocks within \d+: [^\n]*_bed\b/.test(req.prompt);
  // No room for the bed here lately: walk on with the work and try again somewhere else later.
  const bedRefused = recentActions.trim().split('\n').slice(-3).some((l) => /Could not place the bed/.test(l));
  // Night on the surface with no bed and no armour: dig in and wait for morning, as a player does on
  // the first nights, rather than hunt or chop in the dark (run 12 died twice in one night that way).
  // Down a mine it is dark anyway: work on. Not when the last try found nowhere to dig in, or the
  // night was already waited out and something cut it short.
  const equipped = /Equipped: ([^\n]*)/.exec(req.prompt)?.[1] ?? '';
  // A shield counts as a piece: with the chestplate and shield of "Armour and shield" it works on at night.
  const armour =
    (equipped.match(/_(?:helmet|chestplate|leggings|boots)\b|\bshield\b/g) ?? []).length + (inventory.match(/(?:_(?:helmet|chestplate|leggings|boots)|\bshield) x/g) ?? []).length;
  const goodWeapon = /(?:stone|copper|iron|diamond|netherite)_(?:sword|axe)\b/.test(`${inventory} ${equipped}`);
  // Up top: y 55 or more and not shut off from the sky (in a mountain at y 58 it is a mine).
  const surfaceY = Number(/Position: x=[-\d.]+ y=(-?[\d.]+)/.exec(req.prompt)?.[1] ?? 64) >= 55 && !/^Position: [^\n]*, under rock\)/m.test(req.prompt);
  // Not while the bow waits on string: the night is when the spiders are out, as a player short of
  // string stays up for them. Nor, up top in armour with a good sword, while the bow is still to make
  // (or was set aside) and string is short: a turn after spiders instead of sleep. Recording 54 slept
  // through its first night in iron armour with 2 string, worked on the bow by day, set it aside
  // with no spider found, and went into the Nether with only a sword: 12 blazes round its walls at a
  // spawner, and none shot.
  const stringHeld = Number(/\bstring x(\d+)/.exec(inventory)?.[1] ?? 0);
  const bowWanted = !/\bbow x/.test(inventory) && stringHeld < 3;
  // Night hunts only: recording 55's bot looked for spiders by day for the bow (none: they come out at
  // night), and those three turns then sent it to bed at nightfall as if it had looked at night.
  const noSpiders = recentActions.trim().split('\n').slice(-3).filter((l) => /\[spiders for string\][^\n]*String: \d+\/\d+ \(killed 0 spiders, cut 0/.test(l)).length;
  const upForSpiders = bowWanted && surfaceY && armour >= 3 && goodWeapon && noSpiders < 3 && milestone !== 'bow_arrows';
  const nightForString = bowWanted && (milestone === 'bow_arrows' || upForSpiders);
  if (tick >= 13000 && tick <= 22800 && upForSpiders && inOverworld(req.prompt)) {
    return reply('Night up top, and the bow still wants string: the spiders are out now, so after them rather than sleep.', 'spiders for string', `return await getString(3);`);
  }
  // Down a mine early in the night, with the Nether next and the bow still wanting string: up to the
  // surface for the spiders, rather than sleep the night away down there. Recording 65 set the bow
  // aside by day (no spiders about), slept through its night in its obsidian mine at y -55, built its
  // portal down there and went into the Nether with only a sword: no blaze killed in its first 15
  // minutes at a fortress, walled in again and again by their fireballs. Not late in the night (the
  // climb takes a few minutes), nor after a climb up that failed lately, nor from inside a mountain
  // at y 50 or more. The climb goes on to the open sky (climbUp stops there), and a climb that ran out
  // of time goes on at any depth until then: recording 67's bot climbed so three times from its mine
  // under a mountain, each time to y 64 still in the rock, and slept there instead of looking for
  // spiders (from 20, 34 and 47 minutes in).
  const preNether = ['diamond_pickaxe', 'obsidian', 'nether_portal', 'gold_helmet', 'enter_nether', 'blaze_rods'].includes(milestone);
  const upClimbFailed = recentActions.trim().split('\n').slice(-6).some((l) => /\[up for the spiders\] FAILED/.test(l));
  const deepY = Number(/Position: x=[-\d.]+ y=(-?[\d.]+)/.exec(req.prompt)?.[1] ?? 64) < 50;
  // The climb's own line, past a pickaxe made on the way, and a climb begun before the night counts
  // too: recording 85's bot climbed from y -35 to y 78 in two calls, still in the rock, made a stone
  // pickaxe for its worn one, and with the climb's line no longer the last went 58 blocks back down
  // toward its portal for the blaze rods, then up again the turn after (258 minutes in).
  const upLines = recentActions.trim().split('\n');
  let upAt = upLines.length - 1;
  while (upAt > 0 && upAt > upLines.length - 3 && /^Turn \d+ \[(?:remake pickaxe|spare pickaxe|craft stone pickaxe)\] OK/.test(upLines[upAt]!)) upAt--;
  const climbingOn = /\[up (?:for the spiders|before the night)\] OK[^\n]*call again to go on/.test(upLines[upAt] ?? '') && /^Position: [^\n]*, under rock\)/m.test(req.prompt);
  if (tick >= 13000 && tick <= (climbingOn ? 21000 : 18500) && bowWanted && (deepY || climbingOn) && preNether && armour >= 3 && goodWeapon && noSpiders < 3 && !upClimbFailed && inOverworld(req.prompt)) {
    return reply(
      climbingOn
        ? 'Still in the rock on the way up for the spiders, and still night: on up to the open sky.'
        : 'Night, and the bow still wants string before the Nether: up to the surface for the spiders rather than sleep down here.',
      'up for the spiders',
      `return await climbUp(300);`,
    );
  }
  if (tick >= 12542 && tick <= 23400 && bedHere && !nightForString && inOverworld(req.prompt) && !bedRefused && !/Could not sleep|getting into bed/.test(lastFailure)) {
    return reply('Night has fallen and I have a bed: sleep through it instead of fighting in the dark.', 'sleep', `return await sleepInBed();`);
  }
  const restCutShort = /Waited out the night[^\n]*(could not dig in|came out of the shelter)/.test(since) || recentActions.trim().split('\n').slice(-4).filter((l) => /Stopping for the night/.test(l)).length >= 2;
  const night = tick >= 13000 && tick <= 22800 && inOverworld(req.prompt) && !bedHere && surfaceY && !(armour >= 2 && goodWeapon);
  // Wood to take down a mine, as a player takes a few logs along: a pickaxe that wears out down there
  // is remade from sticks, and the iron pickaxe, the sword and the table want more. Side run 6 dug
  // down at night with a log and 2 sticks: its stone pickaxe wore out on the way, at y 51 the new one
  // took the lot, the iron pickaxe then had 1 plank for its sticks, and the logs it went for, 13 and 16 blocks
  // over its head, were not got in 30 s. Side run 5's wore out at y -40 with 1 plank. Up top, with
  // under three logs' worth carried and a tree close by (in the bot's own few blocks of height), a
  // few logs first; not after a failed try, nor once there is a diamond pickaxe (it hardly wears).
  const planksWorth = (re: RegExp, k: number) => [...inventory.matchAll(re)].reduce((n, m) => n + Number(m[1]) * k, 0);
  const woodCarried = planksWorth(/_planks x(\d+)/g, 1) + planksWorth(/_(?:log|stem|wood) x(\d+)/g, 4) + Math.floor(planksWorth(/\bstick x(\d+)/g, 1) / 2);
  const posHere = /Position: x=(-?[\d.]+) y=(-?[\d.]+) z=(-?[\d.]+)/.exec(req.prompt);
  const treeClose = [...req.prompt.matchAll(/\b\w+_log \((-?\d+), (-?\d+), (-?\d+)\) (\d+)m/g)].some(
    (m) => Number(m[4]) <= 24 && Math.abs(Number(m[2]) - Number(posHere?.[2] ?? 64)) <= 6,
  );
  const woodTripFailed = recentActions.trim().split('\n').slice(-8).some((l) => /\[wood (?:to take down|for the Nether)\] FAILED/.test(l));
  // Bound for the Nether next (the bow, diamonds, obsidian and the portal come just before it): more,
  // and with a diamond pickaxe too, as a player takes some logs through. Nothing grows there to cut but
  // the forests' stems, and netherrack wears pickaxes out fast. Recording 69's bot stood by a spruce
  // 3 blocks off with 12 planks' worth before it dug down for diamonds, burnt half of it in a furnace
  // down the mine (no coal), and went through with a log and a stick; its diamond, iron and stone
  // pickaxes wore out on netherrack in 34 minutes, and with a stick, 3 cobbled deepslate and 2
  // diamonds left it dug on with a stone axe, some 10 blocks a turn, 50 blocks over its portal.
  const netherBound = ['bow_arrows', 'diamond_pickaxe', 'obsidian', 'nether_portal', 'gold_helmet', 'enter_nether', 'blaze_rods'].includes(milestone);
  // Down a mine: 12 for sticks, and the wood for what is still to make down there on top: the shield
  // (6 planks) before the armour is done, a table (4) if none is carried. Recording 89's bot went
  // down with 12 planks' worth, made its shield, a second table for the one left behind when an action
  // timed out, an axe and four stone pickaxes, and at y 16 the last one wore out with no stick left:
  // 8 minutes to dig up to the trees by hand.
  const shieldToCome = ['torches', 'bed', 'iron_pickaxe', 'iron_armor'].includes(milestone) && !/\bshield\b/.test(`${inventory} ${equipped}`);
  const woodWanted = netherBound ? NETHER_WOOD : 12 + (shieldToCome ? 6 : 0) + (/crafting_table x/.test(inventory) ? 0 : 4);
  // With next to none (under 8 planks' worth: a table and two pickaxes' sticks), bound for the Nether:
  // to a tree further off too, as mineBlock looks out to the skyline. Recording 77's bot made a bow
  // from its last log up on a mountain at y 94, no tree in its 16 blocks, dug down to its portal and
  // went through with a stick; its diamond pickaxe wore out under the lava sea, and with no table
  // and no planks it dug on by hand, about 8 blocks a call.
  // That one is the last thing before the portal (see enter_nether below), after the food, the
  // arrows and the rest, which a tree further off would otherwise hold up.
  const woodRule =
    inOverworld(req.prompt) && surfaceY && woodCarried < woodWanted && !woodTripFailed && !lastFailure &&
    // At night with no armour only where the next rule takes it down the mine anyway; else it digs in.
    !(night && !['torches', 'bed', 'iron_pickaxe', 'iron_armor', 'diamond_pickaxe'].includes(milestone)) &&
    (['torches', 'bed', 'iron_pickaxe', 'iron_armor', 'water_bucket', 'diamond_pickaxe', 'obsidian'].includes(milestone) || netherBound) &&
    /(?:stone|iron|diamond|netherite)_pickaxe x/.test(inventory) && (netherBound || !/(?:diamond|netherite)_pickaxe x/.test(inventory));
  const logsWanted = Math.max(2, Math.ceil((woodWanted - woodCarried) / 4));
  if (woodRule && treeClose) {
    return netherBound
      ? reply(`Only ${woodCarried} planks' worth of wood on me, and a tree close by: logs to take to the Nether, where nothing grows for sticks and netherrack wears pickaxes out.`, 'wood for the Nether', `return await mineBlock('log', ${logsWanted});`)
      : reply(`Only ${woodCarried} planks' worth of wood on me, and a tree close by: a few logs to take down the mine, for sticks when a pickaxe wears out down there.`, 'wood to take down', `return await mineBlock('log', ${logsWanted});`);
  }
  const woodFar =
    woodRule && netherBound && woodCarried < 8 && !treeClose
      ? reply(`Only ${woodCarried} planks' worth of wood on me and no tree close: logs from one further off before going through, as nothing grows in the Nether for sticks and netherrack wears pickaxes out.`, 'wood for the Nether', `return await mineBlock('log', ${logsWanted});`)
      : undefined;
  // The work is underground anyway (iron, diamonds), with a pickaxe and wood for sticks: spend the
  // night down a mine, as a player does on the first nights, rather than 8 minutes in a hole on the
  // surface (run 17). A shaft dug straight down is as safe as the hole, and it is dark below by day too.
  // Coal for torches is down there too, and so is the iron after the bed: recording 31's first night,
  // with torches next, was 8 minutes in a hole.
  if (
    night && ['torches', 'bed', 'iron_pickaxe', 'iron_armor', 'diamond_pickaxe'].includes(milestone) &&
    /(?:stone|iron|diamond|netherite)_pickaxe x/.test(inventory) && /_(?:log|planks) x|\bstick x/.test(inventory) &&
    !/digDown|No safe way down|Dug down/i.test(`${lastFailure} ${lastAction}`)
  ) {
    return reply('Night, and the work is underground anyway: go down a mine to iron level and work there through the night.', 'mine through the night', `return await digDown(16);`);
  }
  // Down a mine at night with the bed to make: the sheep are up top, in the dark, and the bed's plan
  // would walk up to them. Work ahead on the iron pickaxe down here, and go up for wool by day. And
  // with nothing in reach down here, a branch tunnel on rather than explore (which climbs out first).
  const darkBelow = tick >= 13000 && tick <= 22800 && inOverworld(req.prompt) && !surfaceY && !bedHere;
  if (darkBelow && ['torches', 'bed'].includes(milestone) && /(?:stone|iron|diamond|netherite)_pickaxe x/.test(inventory)) {
    if (nothingNearby) return reply('Night, down a mine, and nothing in reach here: tunnel on to find some.', 'tunnel on', `return await tunnel('ahead', 16);`);
    if (milestone === 'bed' && !/iron_pickaxe x/.test(inventory)) {
      return viaSkill(req, 'Night, down a mine: the sheep are up top in the dark. Work on the iron pickaxe down here and make the bed by day.', 'iron by night', S.makeIronPickaxe, 'makeIronPickaxe()');
    }
  }
  // Nowhere to dig in lately (bare stone with no pickaxe): work on through the night rather than try
  // again every other turn (a bot that lost its pickaxe spent its last 18 turns that way).
  const digInFailed = recentActions.trim().split('\n').slice(-4).some((l) => /No spot to dig in/.test(l));
  if (night && !restCutShort && !digInFailed && !/No spot to dig in|waitOutNight|no need to wait/i.test(lastFailure)) {
    return reply('Night on the surface with no bed and no armour: dig in and wait for morning instead of working in the dark.', 'wait out the night', `return await waitOutNight();`);
  }
  // Gear dropped in the Nether, the bot respawned in the Overworld (or the other way): its clock
  // stands still while the bot is away, so after the night rules, and before starting over with wood,
  // walk back to the portal and through it for the items, as a player goes back for a diamond pickaxe.
  // Recording 40 died in the Nether with its diamond pickaxe and iron armour, and made a new stone
  // pickaxe instead.
  const dimHere = dimensionOf(req.prompt) || 'overworld';
  const droppedAway = /# Items you dropped when you died\n- At [^\n]* in the (?:Nether|Overworld); you are in the/.test(req.prompt);
  const portalSeen = /Blocks within \d+: [^\n]*\bnether_portal\b/.test(req.prompt);
  const portalHere = new RegExp(`^- nether portal \\(${dimHere}\\):`, 'm').test(req.prompt) || portalSeen;
  // But a portal far down a mine with no pickaxe to dig down to it: make one first, as a player
  // would. Recording 49's bot came back to life 130 blocks over its portal at y -54 with nothing
  // and dug toward it by hand, travelTo reporting "Travelled 0 blocks" in 7 of 11 turns, until a
  // skeleton shot it in a cave at y 30.
  const portalY = Number(new RegExp(`^- nether portal \\(${dimHere}\\): \\(-?\\d+, (-?\\d+), -?\\d+\\)`, 'm').exec(req.prompt)?.[1] ?? NaN);
  const hereY = Number(/Position: x=[-\d.]+ y=(-?[\d.]+)/.exec(req.prompt)?.[1] ?? NaN);
  const portalDeep = !portalSeen && portalY < hereY - 16 && !/_pickaxe x/.test(inventory);
  // Into the Nether, though, a weapon and food to heal on first, as a player makes a sword and
  // packs food before going back: over there a bare or starving bot is sent straight
  // back (the re-arm and food rules below), the trip wasted. Recording 55's bot came back to life
  // with nothing, was poisoned down to 3 health by a witch, walked 500 blocks to its portal and went
  // through at 3 health with no food or sword, and was sent back for food. The items' clock stands
  // still meanwhile. Food to heal on even at full health, 8 points or more (what keeps the food
  // milestone done, so that one is worked on until then): recording 86's bot went through at 18
  // health with nothing to eat, got its gear back among the blazes and wither skeletons that had
  // killed it, and was at 6 health with nothing to eat, 487 blocks from the portal.
  const intoNether = /in the Nether; you are in the/.test(req.prompt);
  const readyForNether = goodWeapon && foodPointsCarried(inventory) >= 8;
  if (droppedAway && portalHere && !portalDeep && (!intoNether || readyForNether) && !/no portal|Could not find a way to the death spot/i.test(lastFailure)) {
    return reply(
      'My gear lies where I died, on the other side of the portal, and it does not age while I am away: back through the portal for it.',
      'recover items',
      [
        `if (findBlocks('nether_portal', 32, 1).length) return await recoverItems();`,
        `const p = recall('nether portal (${dimHere})');`,
        `if (p && typeof p === 'object') return bot.entity.position.distanceTo(p) > 6 ? await travelTo(p.x, p.y, p.z) : await enterPortal();`,
        `throw new Error('The items are through the portal, and no portal known this side');`,
      ].join('\n'),
    );
  }
  // What the bag holds, by kind.
  const carried = (re: RegExp) => [...inventory.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0);
  const toolStone = carried(/\b(?:cobblestone|cobbled_deepslate|blackstone) x(\d+)/g);
  // Logs and stems count too: one makes four planks, eight sticks. Side run 8's three pickaxes wore
  // out tunnelling for a fortress (the last two in one call, the diamond one after some 1,500 blocks
  // in 32 minutes); with a log, a stem pair, 14 stone and 4 diamonds in the bag but no sticks or
  // planks to speak of, it dug on by hand at a block every 4 s, netherrack giving nothing.
  const stickMakings = carried(/\bstick x(\d+)/g) + Math.floor(carried(/_planks x(\d+)/g) / 2) * 4 + carried(/_(?:log|stem) x(\d+)/g) * 8;
  // No weapon left (worn out, or lost) once the stone sword has been made, with the makings of one in
  // the bag: make it now, wherever the bot is, as a player would. Recording 87's iron sword wore out
  // at 138:18 as the bot dug soul soil with it in hand in a soul sand valley, and its stone axe in
  // fights with skeletons at 175:56. With cobblestone and sticks in the bag no rule made another
  // weapon, and 11 of its next 18 turns, half of them back for food, were cut short by "skeleton
  // shooting and no weapon". Stone first while iron is
  // still wanted for tools, armour and the bucket; iron after that when two ingots are carried.
  // Before going back for food (each such walk was cut short). Not where the re-arm rule below takes
  // the bot back through the portal for armour: the sword is made over there. Nor with no pickaxe at
  // all: that one is made first (down a mine it is the way out), the sword the turn after.
  // The re-arm rule's test (see there).
  const bareFailed = recentActions.trim().split('\n').slice(-6).some((l) => /\[back to re-arm\] FAILED/.test(l));
  const chestplate = /\b(?:iron|diamond|netherite)_chestplate\b/.test(`${inventory} ${equipped}`);
  const unarmouredForBlazes = milestone === 'blaze_rods' && !chestplate;
  const reArm = dimHere === 'the_nether' && ((armour === 0 && !goodWeapon) || unarmouredForBlazes) && portalHere && !bareFailed;
  const ingots = carried(/\biron_ingot x(\d+)/g);
  const remakeSwordFailed = recentActions.trim().split('\n').slice(-6).some((l) => /\[remake sword\] FAILED/.test(l));
  const ironWanted = ['furnace', 'food', 'torches', 'bed', 'iron_pickaxe', 'iron_armor', 'water_bucket'].includes(milestone);
  if (
    inventory !== '' && !goodWeapon && !reArm && !noPickaxe && !['wood', 'crafting_table', 'wooden_pickaxe', 'stone_pickaxe', 'stone_sword'].includes(milestone) &&
    (toolStone >= 2 || ingots >= 2) && stickMakings >= 1 && !remakeSwordFailed
  ) {
    const kind = ingots >= 2 && (toolStone < 2 || !ironWanted) ? 'iron' : 'stone';
    return reply(
      `No weapon left (worn out or lost), and I carry the makings of a ${kind} sword: make it now.`,
      'remake sword',
      [
        `if (countItem('stick') < 1) await craftItem('stick', 4);`,
        `await craftItem('${kind}_sword', 1);`,
        `await equipBest('weapon');`,
        `return 'swords: ' + bot.inventory.items().filter((i) => i.name.endsWith('_sword')).map((i) => i.name).join(', ');`,
      ].join('\n'),
    );
  }
  // Out of food in the Nether, with health or hunger down: nothing to hunt there, and health comes
  // back only on a nearly full stomach. Back through the portal to eat, as a player goes home for
  // food. Recording 43 ran out at a blaze spawner and waited in a hole for 8 minutes at 6 health and
  // 17 food, its health going nowhere. Over there the food milestone is taken up again.
  const health = Number(/Health: ([\d.]+)\/20/.exec(req.prompt)?.[1] ?? 20);
  const hunger = Number(/Food: (\d+)\/20/.exec(req.prompt)?.[1] ?? 20);
  // Twice: once is tried again, as a player at the portal does not turn back out for one slip.
  // Recording 69's bot, its enterPortal failing 17 blocks over the portal, went off to look for
  // another fortress with one cooked chicken and a carrot left.
  const backForFoodFailed = recentActions.trim().split('\n').slice(-6).filter((l) => /\[back for food\] FAILED/.test(l)).length >= 2;
  // Raw meat in the bag, and a furnace and fuel to cook it: cook it here, as a player puts a furnace
  // down wherever they are. Recording 47 walked back to its portal with 11 raw chicken, a furnace and
  // 7 coal in its bag.
  const cookFailed = recentActions.trim().split('\n').slice(-6).some((l) => /\[cook what I carry\] FAILED/.test(l));
  const raw = rawMeatCarried(inventory);
  const canCook = /\bfurnace x\d/.test(inventory) || /Blocks within \d+: [^\n]*\bfurnace\b/.test(req.prompt);
  // Cooked food only: two raw beef count as food above, but a player with a furnace cooks them.
  const cookedPoints = foodPointsCarried(inventory.replace(new RegExp(`\\b(?:${RAW_MEAT.join('|')}) x\\d+`, 'g'), ''));
  if (dimHere === 'the_nether' && cookedPoints < 12 && (health < 14 || hunger < 18) && raw && canCook && fuelCarried(inventory) && !cookFailed) {
    const n = Math.min(raw.count, 4);
    return reply(
      `Out of cooked food, but I carry ${raw.count} raw ${raw.name}, a furnace and fuel: cook ${n} here rather than walk back to the portal.`,
      'cook what I carry',
      `return await smeltItem('${raw.name}', 'auto', ${n});`,
    );
  }
  // Or nearly out, far from the portal, at any health: the way back is long, and every fight on it
  // costs health that only food brings back. Recording 60's bot fought blazes from its walls by a
  // spawner until its last bite, then set off for its portal 360 blocks off at 6 health, was stopped
  // by mobs in 10 of 19 turns on the way, and was killed by a piglin brute 20 blocks short of it.
  const portalAt = new RegExp(`^- nether portal \\(${dimHere}\\): \\((-?\\d+), (-?\\d+), (-?\\d+)\\)`, 'm').exec(req.prompt);
  const here = /Position: x=(-?[\d.]+) y=(-?[\d.]+) z=(-?[\d.]+)/.exec(req.prompt);
  const portalDist = portalAt && here ? Math.hypot(Number(portalAt[1]) - Number(here[1]), Number(portalAt[3]) - Number(here[3])) : 0;
  const lowForTheWay = foodPointsCarried(inventory) < wayBackFood(portalDist) && portalDist > WAY_BACK_FAR;
  // Once on the way back, on to the portal: a player who turned for home does not turn round again
  // halfway. Recording 67's bot set off 246 blocks out with too little food for the way; each time a
  // walk left it inside WAY_BACK_FAR of the portal (61 blocks off, then 22) it went back to the
  // blaze rods, and the first time it walked back out past WAY_BACK_FAR and was sent home again.
  // Not counting a craft or two done on the spot since (a pickaxe, a bow from string, cooking what it
  // carries): recording 85's bot, back for food 752 blocks, came out 2 blocks from its portal, made a
  // stone pickaxe and a bow there, and set off back to its fortress 1250 blocks off.
  const turns = recentActions.trim().split('\n').filter((l) => /^Turn \d+ \[/.test(l));
  let lastAt = turns.length - 1;
  while (lastAt >= turns.length - 3 && lastAt > 0 && /^Turn \d+ \[(?:remake pickaxe|spare pickaxe|bow from string|cook what I carry)\] OK/.test(turns[lastAt]!)) lastAt--;
  const lastTurn = turns[lastAt] ?? '';
  // A failed turn too, once (see backForFoodFailed): recording 69's bot, its last walk 1 block across
  // and 17 over the portal, failed to get in and turned back out. And a walk that arrived (it ends a
  // few blocks short of the portal, and the next turn goes in): side run 11's bot, "Arrived" by its
  // portal, went back 211 blocks to the fortress, was sent home again from there, and went to and
  // fro like that, by its portal five times in 6 minutes.
  // On until it carries enough for the way back from the fortress it would turn round for, not from
  // where it stands: each walk home lowers that. Recording 87's bot, sent home 561 blocks out,
  // turned round for its fortress whenever a walk took it a little nearer the portal, and was sent
  // home again a walk or two later: three times in 8 minutes.
  const fortAt = /^- nether fortress: \((-?\d+), (-?\d+), (-?\d+)\)/m.exec(req.prompt);
  const fortFromPortal = fortAt && portalAt ? Math.hypot(Number(fortAt[1]) - Number(portalAt[1]), Number(fortAt[3]) - Number(portalAt[3])) : 0;
  const goingBack = /\[back for food\] (?:OK|INTERRUPTED|FAILED)/.test(lastTurn) && foodPointsCarried(inventory) < wayBackFood(Math.max(portalDist, fortFromPortal));
  if (dimHere === 'the_nether' && ((foodPointsCarried(inventory) < 6 && (health < 14 || hunger < 18)) || lowForTheWay || goingBack) && portalHere && !backForFoodFailed) {
    return reply(
      goingBack && !lowForTheWay && foodPointsCarried(inventory) >= 6
        ? `On back to the portal for food, ${Math.round(portalDist)} blocks off: nearly there, and too little food carried to go back out.`
        : lowForTheWay && foodPointsCarried(inventory) >= 6
        ? `Nearly out of food in the Nether, ${Math.round(portalDist)} blocks from the portal: back through it to eat and stock up while I still have some for the way.`
        : 'Out of food in the Nether, and my health will not come back on an empty stomach: back through the portal to eat.',
      'back for food',
      [
        `if (findBlocks('nether_portal', 32, 1).length) return await enterPortal();`,
        `const p = recall('nether portal (the_nether)');`,
        `if (p && typeof p === 'object') return bot.entity.position.distanceTo(p) > 6 ? await travelTo(p.x, p.y, p.z) : await enterPortal();`,
        `throw new Error('Out of food, and no portal known this side');`,
      ].join('\n'),
    );
  }
  // In the Nether with no weapon and no armour (lost in a death there): back through the portal to
  // make them again, as a player would not walk the Nether bare. Over there the lost milestones come
  // first (regearTarget). Recording 50's bot, killed by a piglin brute, came back through with nothing
  // and searched for a fortress for 20 minutes holding a crafting table.
  // For the blazes, a sword is not enough: no chestplate, and back for one too, as a player does not
  // stand at a spawner unarmoured. Side run 2's bot, killed by 12 blazes and with its iron chestplate
  // and shield lying among them, came back through the portal with a stone sword, failed to reach the
  // spot, and set off for the same spawner in no armour.
  if (reArm) {
    return reply(
      unarmouredForBlazes && goodWeapon
        ? 'In the Nether for blazes with no chestplate: back through the portal to make armour again before going near a spawner.'
        : 'In the Nether with no weapon and no armour: back through the portal to make them again before going on.',
      'back to re-arm',
      [
        `if (findBlocks('nether_portal', 32, 1).length) return await enterPortal();`,
        `const p = recall('nether portal (the_nether)');`,
        `if (p && typeof p === 'object') return bot.entity.position.distanceTo(p) > 6 ? await travelTo(p.x, p.y, p.z) : await enterPortal();`,
        `throw new Error('No weapon or armour, and no portal known this side');`,
      ].join('\n'),
    );
  }
  // Short of wood for it: the wood rule below first (a bot with 6 planks and no logs called this nine
  // times, each "Need 1 more planks: mine a log first", wandering between).
  const woodShort = /No fuel|No (?:\w+_)?log within|more (?:\w+_)?(?:planks|log)\b|no planks to make one|Could not mine any (?:\w+_)?log/i;
  // Ore that wants an iron pickaxe (gold, diamond, redstone) with only a stone one carried: the iron
  // one, not one more stone one. Recording 40, back from a death, went for gold for a helmet and
  // crafted five more stone pickaxes in under five minutes, each "drops nothing without the right tool (e.g.
  // iron_pickaxe)", then set the helmet aside.
  // No pickaxe left, or the last one nearly worn out, with the makings of a stone one in the bag:
  // make it now, wherever the bot is, as a player would. Recording 49's three pickaxes wore out one
  // after another as it dug round a Nether fortress (the diamond one after some 1,300 blocks in 42
  // minutes); with 13 cobblestone, 3 sticks and a crafting table carried it went on without one for
  // 15 minutes, its walks there timing out where the way needed digging.
  const diamonds = carried(/\bdiamond x(\d+)/g);
  const pickCount = carried(/_pickaxe x(\d+)/g);
  const lastPickLeft = Number(/Wearing out: [^\n]*?_pickaxe \((\d+)\//.exec(req.prompt)?.[1] ?? Infinity);
  const pickFailed = recentActions.trim().split('\n').slice(-6).some((l) => /\[(?:remake|spare) pickaxe\] FAILED/.test(l));
  if (
    !['wooden_pickaxe', 'stone_pickaxe'].includes(milestone) && inventory !== '' && (pickCount === 0 || (pickCount === 1 && lastPickLeft <= 20)) &&
    (toolStone >= 3 || diamonds >= 3) && stickMakings >= 2 && !pickFailed
  ) {
    // Three diamonds carried make a diamond one, as a player would rather than a stone one: it digs
    // twelve times as long.
    const kind = diamonds >= 3 ? 'diamond' : 'stone';
    return reply(
      pickCount ? `My last pickaxe is nearly worn out, and I carry the makings of a ${kind} one: make a spare now.` : `My pickaxe is worn out, and I carry the makings of a ${kind} one: make it now.`,
      pickCount ? 'spare pickaxe' : 'remake pickaxe',
      [`if (countItem('stick') < 2) await craftItem('stick', 4);`, `return await craftItem('${kind}_pickaxe', 1);`].join('\n'),
    );
  }
  // Out of the Overworld with no pickaxe and no stone for one: a wooden one from the wood carried, as
  // netherrack gives nothing dug by hand. Side run 6's last stone pickaxe wore out on a Nether ledge
  // between two drops; with 4 planks and 2 logs in the bag it went on without one, out of blocks, every
  // walk back to rock digging none.
  const woodPlanks = carried(/_planks x(\d+)/g) + carried(/_(?:log|stem) x(\d+)/g) * 4;
  if (
    !inOverworld(req.prompt) && inventory !== '' && pickCount === 0 && toolStone < 3 && !pickFailed &&
    woodPlanks >= (carried(/\bstick x(\d+)/g) >= 2 ? 3 : 5)
  ) {
    return reply(
      'No pickaxe, and no stone here for one: make a wooden one from the wood I carry, to dig netherrack for blocks again.',
      'remake pickaxe',
      [`if (countItem('stick') < 2) await craftItem('stick', 4);`, `return await craftItem('wooden_pickaxe', 1);`].join('\n'),
    );
  }
  const wantPick = /without the right tool \(e\.g\. (\w+)_pickaxe\)/i.exec(lastFailure)?.[1];
  if (wantPick === 'iron' && /\bstone_pickaxe x/.test(inventory) && !/\b(?:iron|diamond|netherite)_pickaxe x/.test(inventory)) {
    return viaSkill(req, 'This ore needs an iron pickaxe, and a stone one is all I have: mine and smelt iron for one.', 'iron pickaxe', S.makeIronPickaxe, 'makeIronPickaxe()');
  }
  if (
    !/more (?:\w+_)?(?:planks|log)\b|no planks to make one/i.test(lastFailure) &&
    (/without the right tool|Craft one first/i.test(lastFailure) || (milestone === 'stone_pickaxe' && noPickaxe && !nothingNearby))
  ) {
    return reply(
      'No pickaxe that can mine this (lost or worn out?), so make a stone one: a wooden one first if needed, to mine the cobblestone.',
      'remake pickaxe',
      REMAKE_PICKAXE,
    );
  }
  // Short of wood or fuel: get that first, before any rule that would only try the same thing again
  // (a worn iron pickaxe to remake with no planks for sticks failed 750 times over 10 minutes).
  // Deep in a mine with nothing to burn or cut: back up to the surface, where the trees are.
  const posY = Number(/Position: x=[-\d.]+ y=(-?[\d.]+)/.exec(req.prompt)?.[1] ?? 64);
  // Nothing to burn under rock (down a mine, in a tunnel through a hill): coal first, the commonest ore
  // (none below y 0), as a player does down there; mineBlock branch-mines for it when none shows in the
  // walls. Recording 88's bot, down a mine at y 24 with only the 2 planks kept for sticks, climbed out
  // into a hill and from under its rock (y 64 to 80) went for logs it could not reach ("No way to the log
  // from under the rock" twice, then "No log within 48 blocks that the bot could reach"): 9 turns for its
  // fuel. Once: then wood, as below.
  const coalTried = recentActions.split('\n').slice(-6).some((l) => /\[get fuel\] FAILED[^\n]*No coal/.test(l));
  if (inOverworld(req.prompt) && posY >= 0 && (posY < 50 || /^Position: [^\n]*, under rock\)/m.test(req.prompt)) && /No fuel/i.test(lastFailure) && !coalTried) {
    return reply('Nothing to burn in the furnace, and no trees down here: branch-mine for coal, the commonest ore.', 'get fuel', `return await mineBlock('coal', 3);`);
  }
  // Short of wood deep down: up first. Run 17, out of planks for sticks at y 35, set off for a log 28
  // blocks over its head and gave up after 30 s of the way up; at y 3 the same turn after a climb.
  if (inOverworld(req.prompt) && posY < 45 && woodShort.test(lastFailure)) {
    return reply('Nothing to burn and no trees down here: climb back up to the surface for wood.', 'climb to the surface', `return await climbUp(64);`);
  }
  // The bow's makings are up top (chickens on the grass, spiders at night, gravel by the rivers). Run
  // 19 built its portal by the lava 60 blocks down and started on them there, in the dark among the
  // mobs that spawn in it: two minutes of running from zombies, skeletons and creepers, then a
  // creeper killed it, with the diamond pickaxe and the iron armour.
  // A climb stopped on the way (water over the stairs every way, gravel) says to tunnel on a few blocks
  // and try again from there: do that, twice at most, before starting on the bow down there (recording
  // 28 went for gravel in a lake from there instead, and drowned under its rock roof).
  const lines = recentActions.trim().split('\n').filter((l) => /^Turn \d+ \[/.test(l));
  const climbFailed = lines.slice(-3).some((l) => /\[climb to the surface\] FAILED/.test(l));
  const climbFails = lines.slice(-6).filter((l) => /\[climb to the surface\] FAILED/.test(l)).length;
  if (milestone === 'bow_arrows' && inOverworld(req.prompt) && posY < 45) {
    const lastLine = lines.at(-1) ?? '';
    if (!climbFailed || /\[tunnel on\]/.test(lastLine)) {
      return reply('The bow and arrows need the surface (chickens on the grass, spiders at night): climb back up out of the dark caves first.', 'climb to the surface', `return await climbUp(64);`);
    }
    if (/\[climb to the surface\] FAILED/.test(lastLine) && climbFails <= 2) {
      const way = ['north', 'east', 'south', 'west'][callIndex % 4];
      return reply(`The way up is blocked here: tunnel ${way} a few blocks and climb from there.`, 'tunnel on', `return await tunnel('${way}', 8);`);
    }
  }
  if (/No fuel/i.test(lastFailure)) {
    return reply('Nothing to burn in the furnace: mine coal if there is some close, else cut logs.', 'get fuel', `if (inSight('coal_ore', 32)) return await mineBlock('coal_ore', 3);\nreturn await mineBlock('log', 3);`);
  }
  if (/Mine some logs|Need logs|more (?:\w+_)?(?:planks|log)\b|no planks to make one/i.test(lastFailure)) {
    return reply('Out of wood; get more logs first.', 'collect logs', `return await mineBlock('log', 3);`);
  }
  // Up from a mine for wood: on up, then cut it, before the stage's own rule sends the bot back down.
  // Recording 58's bot climbed 75 blocks for wood to smelt its iron, then dug straight back down for
  // the lava with none, and two turns later set off for a log from 35 blocks under the ground.
  let woodAt = lines.length - 1;
  while (woodAt >= 0 && /\[climb to the surface\] OK/.test(lines[woodAt]!)) woodAt--;
  const climbsForWood = woodAt >= 0 && woodAt < lines.length - 1 && woodShort.test(lines[woodAt]!) ? lines.length - 1 - woodAt : 0;
  if (climbsForWood && inOverworld(req.prompt)) {
    if (posY < 45 && climbsForWood <= 3 && /call again/.test(lines.at(-1)!)) {
      return reply('On up to the surface for the wood.', 'climb to the surface', `return await climbUp(64);`);
    }
    if (posY >= 50) return reply('Up from the mine for wood: cut some before going back down.', 'collect logs', `return await mineBlock('log', 4);`);
  }
  // Past the iron pickaxe, keep two stone ones for plain rock (see toolEconomy.ts): the iron one
  // lasts for the ore. Cheap with the cobblestone carried anyway. Two, as a player carries: with one,
  // each time it broke in the middle of a tunnel the iron one dug the rest of the call's rock. Side
  // run 17's stone pickaxe broke mid-call five times in 39 minutes, and its iron pickaxe wore out at
  // y -50 on the diamond tunnel, with no iron left for another and iron rare down there.
  const cobble = Number(/cobblestone x(\d+)/.exec(inventory)?.[1] ?? 0) + Number(/cobbled_deepslate x(\d+)/.exec(inventory)?.[1] ?? 0);
  // Enough for the two sticks: two sticks, two planks or a log. With one plank the craft failed every
  // other turn for 10 minutes in run 13, between turns on the milestone.
  const sum = (re: RegExp) => [...inventory.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0);
  // Sticks it could make (2 planks make 4, a log 4 planks). With the diamond pickaxe still to come,
  // enough for its 2 sticks as well: run 17 made its spare from the last 2 sticks, mined 4 diamonds
  // at y -9 with no wood left for the pickaxe's sticks, and drowned walking to a tree for them.
  const sticksCould = sum(/\bstick x(\d+)/g) + Math.floor(sum(/_planks x(\d+)/g) / 2) * 4 + sum(/_(?:log|stem|wood) x(\d+)/g) * 8;
  const diamondAhead = !/diamond_pickaxe x/.test(inventory) && ['iron_armor', 'water_bucket', 'bow_arrows', 'diamond_pickaxe'].includes(milestone);
  const stonePicks = Number(/\bstone_pickaxe x(\d+)/.exec(inventory)?.[1] ?? 0);
  // The second from wood to spare beyond the first's sticks (and the diamond pickaxe's).
  const wood = sticksCould >= (diamondAhead ? 4 : 2) + (stonePicks > 0 ? 2 : 0);
  // Not once there is a diamond pickaxe: it digs everything (see toolEconomy). A spare is not worth
  // a trek either: once it has failed lately (no table about and no planks for one),
  // go on with the iron one, as a player would. Recording 26 went from the spare to the logs for a
  // table and back, every turn, while the trees up the hill stayed out of the pathfinder's reach.
  const spareFailed = recentActions.trim().split('\n').slice(-10).some((l) => /\[spare stone pickaxe\] FAILED/.test(l));
  if (
    ['iron_armor', 'water_bucket', 'diamond_pickaxe', 'obsidian', 'nether_portal'].includes(milestone) &&
    inOverworld(req.prompt) && /iron_pickaxe x/.test(inventory) && stonePicks < 2 && !/diamond_pickaxe x|netherite_pickaxe x/.test(inventory) &&
    cobble >= 3 && wood && !spareFailed && !/stone_pickaxe|stick|planks|crafting/i.test(lastFailure)
  ) {
    return viaSkill(req, 'A stone pickaxe for the plain rock, so the iron one lasts for the ore.', 'spare stone pickaxe', S.craftStonePickaxe, 'craftStonePickaxe()');
  }
  // A stone axe once there is cobblestone and wood to spare, as a player makes one early: logs come off
  // in a quarter of the time, and a crafting table put down comes back up in under a second, so it goes
  // along even at the end of an action. Recording 57 crafted its iron pickaxe 5 s before the deadline,
  // left the table (3.75 s to dig by hand), and 30 blocks down for the chestplate had no table and no
  // wood, and climbed out for logs. Up to the water bucket, at the surface (down a mine the wood goes
  // on sticks), not after a failure, and not again for a while once a try has failed.
  const axeFailed = recentActions.trim().split('\n').slice(-10).some((l) => /\[stone axe\] FAILED/.test(l));
  const tableOk = /\bcrafting_table x/.test(inventory) || sum(/_planks x(\d+)/g) + sum(/_(?:log|stem|wood) x(\d+)/g) * 4 >= 6;
  if (
    !lastFailure &&
    ['furnace', 'food', 'torches', 'bed', 'iron_pickaxe', 'iron_armor', 'water_bucket'].includes(milestone) &&
    inOverworld(req.prompt) && posY >= 50 && /(?:stone|iron|diamond|netherite)_pickaxe x/.test(inventory) &&
    !/\b(?:wooden|stone|iron|golden|diamond|netherite)_axe x/.test(inventory) &&
    cobble >= 3 && sticksCould >= 4 && tableOk && !axeFailed
  ) {
    return viaSkill(req, 'A stone axe: logs come off four times faster, and a crafting table put down comes back up in a moment.', 'stone axe', S.craftStoneAxe, 'craftStoneAxe()');
  }
  // A bow from the string carried, as a player makes one as soon as there is string for it, whatever
  // the stage. Recording 75 finished the bow stage with 32 snowballs, then took 17 string from cave
  // spiders at their spawners and went into the Nether with 26 arrows and no bow: its first bow was
  // made only after it died there. Not after a failure, and not again for a while once a try failed.
  const bowFailed = recentActions.trim().split('\n').slice(-10).some((l) => /\[bow from string\] FAILED/.test(l));
  const early = ['wood', 'crafting_table', 'wooden_pickaxe', 'stone_pickaxe', 'weapon'].includes(milestone);
  if (
    !lastFailure && !bowFailed && !early && !/\bbow x/.test(`${inventory} ${equipped}`) &&
    Number(/\bstring x(\d+)/.exec(inventory)?.[1] ?? 0) >= 3 && sticksCould >= 3 && tableOk
  ) {
    return reply('String enough for a bow and none carried: craft it now, for the arrows and the blazes.', 'bow from string', [
      `if (countItem('stick') < 3) await craftItem('stick', 4);`,
      `return await craftItem('bow', 1);`,
    ].join('\n'));
  }
  // Arrows from the feathers and flint carried, as a player crafts them once there is a bow to shoot
  // them with, whatever the stage. Recording 44 went into the Nether with a bow, 2 arrows, 2 feathers
  // and 8 flint: after a death its bow-stage turns went to a sword and leggings, the stage was set
  // aside, and the 8 arrows were never made. It used its last 2 on the first blazes.
  const held = (n: string) => Number(new RegExp(`\\b${n} x(\\d+)`).exec(inventory)?.[1] ?? 0);
  const arrowsFailed = recentActions.trim().split('\n').slice(-10).some((l) => /\[arrows from what I carry\] FAILED/.test(l));
  const arrowCrafts = Math.min(held('feather'), held('flint'), Math.ceil(Math.max(0, 64 - held('arrow')) / 4));
  if (!lastFailure && !arrowsFailed && /\bbow x/.test(`${inventory} ${equipped}`) && arrowCrafts > 0) {
    return reply(`A bow, ${held('feather')} feathers and ${held('flint')} flint: craft the arrows they make before going on.`, 'arrows from what I carry', [
      `const k = Math.min(countItem('feather'), countItem('flint'), ${arrowCrafts});`,
      `if (countItem('stick') < k) await craftItem('stick', k - countItem('stick'));`,
      `return await craftItem('arrow', Math.min(k, countItem('stick')) * 4);`,
    ].join('\n'));
  }
  // An iron sword before the Nether. makeIronArmor makes one last, and the milestone is done with the
  // chestplate and shield, so a call cut short there leaves it out: recording 40 went into the Nether
  // with a stone sword. Between steps that went well (a failure has its own rules), and not again for
  // a while once it has failed (no iron near, say).
  const swordFailed = recentActions.trim().split('\n').slice(-10).some((l) => /\[iron sword\] FAILED/.test(l));
  if (
    !lastFailure &&
    ['water_bucket', 'diamond_pickaxe', 'obsidian', 'nether_portal', 'gold_helmet', 'bow_arrows', 'enter_nether'].includes(milestone) &&
    inOverworld(req.prompt) && !/(?:iron|diamond|netherite)_sword\b/.test(`${inventory} ${equipped}`) &&
    /(?:stone|iron|diamond|netherite)_pickaxe x/.test(inventory) && !swordFailed
  ) {
    return viaSkill(req, 'An iron sword before the Nether: a stone one is too weak for blazes and wither skeletons.', 'iron sword', S.makeIronSword, 'makeIronSword()');
  }
  // Iron leggings and boots before the Nether, as a player goes in with more than a chestplate (the
  // gold helmet takes the head). Recording 40 went in with a chestplate and a shield, lost 11 health to
  // three hits from an enderman, and a ghast finished it. Once the diamond pickaxe is made, at the
  // depth where the iron is; between steps that went well, and not again for a while once it fails.
  // A call that ran out of time with iron gained is on its way, not stuck: once more straight on, as a
  // player keeps at it. Recording 43's first call mined 7 raw iron, ran out of time putting a furnace
  // down, and the iron went to the Nether unsmelted.
  // So is one that stopped with iron in hand or still in the furnace ("iron ingots so far: 0 of 11 (raw
  // iron 0, 6 more in the furnace)": 10 s an ingot outlasts one action). Recording 56 took each of its
  // three for a failure, 10 actions apart, the last at 4 of 7 ingots with 3 more cooking, then went
  // into the Nether with 4 ingots and 3 raw iron in its bag, and fought blazes in a chestplate and a gold
  // helmet.
  const legsLines = recentActions.trim().split('\n').slice(-10).filter((l) => /\[leggings and boots\] FAILED/.test(l));
  const ironSoFar = (l: string) => {
    const m = /iron ingots so far: (\d+) of \d+ \(raw iron (\d+), (\d+) more in the furnace\)/.exec(l);
    return !!m && Number(m[1]) + Number(m[2]) + Number(m[3]) > 0;
  };
  const legsGoing = (l: string) => (/timed out|ran out of time/i.test(l) && /inventory:.*\+\d+ (?:raw_iron|iron_ingot|iron_leggings|iron_boots)\b/.test(l)) || ironSoFar(l);
  const legsFailed = legsLines.filter((l) => !ironSoFar(l)).length >= 2 || legsLines.length >= 5 || legsLines.some((l) => !legsGoing(l));
  const lastLine = recentActions.trim().split('\n').at(-1) ?? '';
  const legsOnTheWay = /\[leggings and boots\] FAILED/.test(lastLine) && legsGoing(lastLine);
  const gear = `${inventory} ${equipped}`;
  // Not with the obsidian cast under way or the portal still to build on it: recording 41's bot, 60
  // blocks down with 9 of 10 cast, went up to its furnace for the iron, was buried in gravel twice on
  // the way (20 health to 12), and dug the 60 blocks down again for the last one.
  const casting = (milestone === 'obsidian' && /\bobsidian x/.test(inventory)) || milestone === 'nether_portal';
  if (
    (!lastFailure || legsOnTheWay) &&
    !casting &&
    ['obsidian', 'nether_portal', 'gold_helmet', 'enter_nether'].includes(milestone) &&
    inOverworld(req.prompt) && /(?:iron|diamond|netherite)_chestplate/.test(equipped) &&
    !(/(?:iron|diamond|netherite)_leggings/.test(gear) && /(?:iron|diamond|netherite)_boots/.test(gear)) &&
    /(?:stone|iron|diamond|netherite)_pickaxe x/.test(inventory) && !legsFailed
  ) {
    return viaSkill(req, 'Iron leggings and boots before the Nether: a chestplate alone leaves most hits to land in full.', 'leggings and boots', S.makeIronLegsBoots, 'makeIronLegsBoots()');
  }
  // Raw meat cooked before the Nether, as a player cooks the lot at the furnace before going through:
  // in there it is eaten raw (raw chicken can poison). Recording 53's bot went in with 13 raw chicken
  // and 3 raw mutton, a furnace and 15 coal in its bag besides 6 cooked, and ate 10 raw ones in there,
  // 6 of them chicken. Four at a time (40 s of cooking a turn).
  const cookAllFailed = recentActions.trim().split('\n').slice(-6).some((l) => /\[cook for the Nether\] FAILED/.test(l));
  const rawNow = rawMeatCarried(inventory);
  if (
    !lastFailure &&
    ['gold_helmet', 'enter_nether', 'blaze_rods'].includes(milestone) &&
    inOverworld(req.prompt) &&
    rawNow &&
    rawNow.count >= 3 &&
    /\bfurnace x\d/.test(inventory) &&
    fuelCarried(inventory) &&
    !cookAllFailed
  ) {
    const n = Math.min(rawNow.count, 4);
    return reply(
      `Cook the raw ${rawNow.name} I carry before the Nether (${rawNow.count} of it): there it would be eaten raw.`,
      'cook for the Nether',
      `return await smeltItem('${rawNow.name}', 'auto', ${n});`,
    );
  }
  // Food for the Nether, as a player stocks up before going in: there is nothing to hunt there, and
  // health comes back only on a full stomach. On the surface with animals in sight, up to
  // NETHER_FOOD hunger points. Recording 43 went in with less, ate its last raw mutton at a blaze
  // spawner, and sat 5 minutes in a hole at 9 health that went down to 6 instead of up. Recording 60
  // went in with about 60 counting raw meat and a potato, and ate the lot in 35 minutes, 15 blazes
  // killed from walls with a sword; the last WAY_BACK_FOOD of them are for the way back. Recording 74
  // went in with about 70, healed after a skeleton's arrows, blaze fire and two wither skeletons at
  // the fortress, and was sent back for food 24 minutes in, 565 blocks from its portal, no rods yet.
  const foodFailed = recentActions.trim().split('\n').slice(-10).some((l) => /\[food for the Nether\] FAILED/.test(l));
  // The pearls' plan goes back through the portal by day, or from deep down (see 'ender_pearls'):
  // that trip wants the same food. Recording 70's bot set out for its portal at y -54 for pearls with
  // little food, lost its pickaxe on the way, and had to climb back up for food before it went through.
  const pearlsThrough = milestone === 'ender_pearls' && (tick < 12500 || posY < 40);
  // None in sight on the way to the portal, but some seen lately not far off: back to them first
  // (huntAndCook walks back to the nearest seen, with goToSeen), as a player turns back for the herd
  // passed on the way rather than go through short. Recording 80's bot went in with 66 points (5
  // bread, 4 cooked and 2 raw porkchops, 3 potatoes), the last of three pigs it walked back to
  // killed, and was sent back for food 13 minutes in, 504 blocks from its portal with no rods yet:
  // the trip back and in again took 19 minutes; recordings 76 and 77 were sent back too, all three
  // with no rods. Four such turns at most in twelve.
  const animalsInSight = /Entities within 32: [^\n]*\b(?:cow|pig|sheep|chicken|rabbit|mooshroom) \d+m/.test(req.prompt);
  const seenTries = recentActions.trim().split('\n').slice(-12).filter((l) => /\[food for the Nether\]/.test(l)).length;
  const seenNear = (nearestFoodSeen(req.prompt) ?? Infinity) <= 160;
  const backToSeen = milestone === 'enter_nether' && !animalsInSight && seenNear && seenTries < 4;
  if (
    !lastFailure &&
    (['iron_armor', 'water_bucket', 'diamond_pickaxe', 'obsidian', 'nether_portal', 'gold_helmet', 'bow_arrows', 'enter_nether', 'blaze_rods'].includes(milestone) || pearlsThrough) &&
    inOverworld(req.prompt) && posY >= 50 && !/\bunder rock\b/.test(req.prompt) &&
    foodPointsCarried(inventory) < NETHER_FOOD && !foodFailed &&
    (animalsInSight || backToSeen) &&
    !(milestone === 'obsidian' && /\bobsidian x/.test(inventory))
  ) {
    if (!animalsInSight) {
      return viaSkill(req, 'Food for the Nether: none in sight, but animals were seen lately not far off. Back to them before going through: nothing to hunt in there.', 'food for the Nether', S.huntAndCook, 'huntAndCook(2)');
    }
    return viaSkill(req, 'Food for the Nether while animals are about: nothing to hunt there, and health only comes back on a full stomach.', 'food for the Nether', S.huntAndCook, 'huntAndCook(2)');
  }
  // Arrows for the blazes, up to 64, while chickens are about and there is flint or gravel to hand, as
  // a player tops up before a fortress: a blaze takes three or four hits, and misses go into the lava.
  // Recording 72's bot went in with 20 (the bow milestone set aside short of its 32), killed 3 blazes
  // at its first spawner, the last 2 with 7 shots, and had none left two minutes after the first; it
  // ended with 6 rods, 2 of them by sword through windows in its walls. Three tries in ten turns at
  // most, and none after one that failed or got nowhere: no arrows made, and no flint or feathers
  // gained toward them. Recording 75's bot, back from a death with 8 arrows, spent its first try
  // breaking 50 gravel for 7 flint, made none yet, and was sent on to the Nether with the 8.
  const arrowTries = recentActions.trim().split('\n').slice(-10).filter((l) => /\[arrows for the blazes\]/.test(l));
  const arrowsNowhere = (l: string) => /Arrows: \d/.test(l) && !/Arrows: \d+\/\d+ \(made/.test(l) && !/\| inventory: [^\n]*\+\d+ (?:flint|feather)\b/.test(l);
  if (
    !lastFailure &&
    ['diamond_pickaxe', 'obsidian', 'nether_portal', 'gold_helmet', 'enter_nether', 'blaze_rods'].includes(milestone) &&
    inOverworld(req.prompt) && posY >= 50 && !/\bunder rock\b/.test(req.prompt) &&
    /\bbow x/.test(`${inventory} ${equipped}`) && held('arrow') < 48 &&
    /Entities within 32: [^\n]*\bchicken \d+m/.test(req.prompt) &&
    (held('flint') >= 4 || /Blocks within \d+: [^\n]*\bgravel\b/.test(req.prompt)) &&
    arrowTries.length < 3 && !arrowTries.some((l) => /FAILED/.test(l) || arrowsNowhere(l))
  ) {
    return reply(
      `Arrows for the blazes (${held('arrow')} now): chickens are about for feathers, and flint to hand. A blaze takes three or four hits, and misses go into the lava.`,
      'arrows for the blazes',
      'return await makeArrows(64);',
    );
  }
  // About to go through with less food than the way there and back takes (back from a death, or
  // from a mine with no animals in sight): food first, up on the surface if need be. Recording 62's
  // bot, back from a death, killed a cow, dug for iron through the night, went through its portal from
  // the mine with 3 raw beef, walked 81 blocks toward a fortress and was sent straight back for food
  // (under WAY_BACK_FOOD that far from the portal), the trip wasted. Six tries at most in ten turns.
  // Three times WAY_BACK_FOOD: the way there, the way back, and the time at the fortress between.
  // With twice it, recording 67's bot went through from its mine with 42 points, was down to 12 ten
  // minutes after reaching a fortress (fires and fights burn food as health comes back), and had to
  // walk 246 blocks back with no blaze rods.
  const shortTries = recentActions.trim().split('\n').slice(-10).filter((l) => /\[(?:food before the Nether|up for food)\]/.test(l));
  // Or back from the Nether for food, the food milestone taken up again down by the portal with no
  // animals in sight: up to them, as a player climbs out of the mine to hunt. Recording 69's bot came
  // back through its portal at y -60 and hunted with random walks in the rock.
  const deepHere = posY < 50 || /\bunder rock\b/.test(req.prompt);
  const huntDeep = milestone === 'food' && deepHere && !/Entities within 32: [^\n]*\b(?:cow|pig|sheep|chicken|rabbit|mooshroom) \d+m/.test(req.prompt);
  if (
    !lastFailure &&
    (['enter_nether', 'blaze_rods'].includes(milestone) || pearlsThrough || huntDeep) &&
    inOverworld(req.prompt) &&
    foodPointsCarried(inventory) < 3 * WAY_BACK_FOOD &&
    shortTries.length < 6 &&
    !shortTries.some((l) => /FAILED/.test(l))
  ) {
    // To the open sky (climbUp stops there): climbUp(64) under a mountain stopped in the rock at y 64,
    // as recording 67's climbs for the spiders did, and from there this rule's next climb went nowhere.
    if (deepHere) {
      return reply(
        huntDeep ? 'Short of food, and there is nothing to hunt down here: up to the surface for it first.' : 'Short of food for the Nether, and there is nothing to hunt down here: up to the surface for it first.',
        'up for food',
        'return await climbUp(300);',
      );
    }
    return viaSkill(req, 'Short of food for the way there and back: hunt and cook before going through.', 'food before the Nether', S.huntAndCook, 'huntAndCook(2)');
  }
  // Blocks for the Nether, as a player takes a stack or two of cobblestone through: bridges over its
  // lava seas, pillars up to a fortress and the reflexes' walls against blazes all take them, and
  // netherrack is often out of reach out there. Recording 65 went in with 124 and had none left 14
  // minutes later, by a fortress over a 32-block drop (one leg toward a spawner bridged 37 blocks,
  // and each perch wall took 13); then its legs stopped at "a gap ahead" every way and its walls no
  // longer closed. This floor of 96 would not have held that bot back: what tops up in a fortress
  // is its bricks (see restockFiller). Down a mine a tunnel gives two a step; up top, stone in sight.
  // Three turns at most.
  const buildable = sum(/\b(?:cobblestone|cobbled_deepslate|netherrack|blackstone|basalt|andesite|diorite|granite|tuff|dirt|nether_bricks|nether_wart_block|warped_wart_block) x(\d+)/g);
  const blockTries = recentActions.trim().split('\n').slice(-8).filter((l) => /\[blocks for the Nether\]/.test(l));
  if (
    !lastFailure &&
    ['enter_nether', 'blaze_rods'].includes(milestone) &&
    inOverworld(req.prompt) &&
    buildable < 96 &&
    /_pickaxe x/.test(inventory) &&
    blockTries.length < 3 &&
    // Nor after a try that got nowhere: recording 83's portal stood in the deep dark, where the tunnel
    // stops at once by sculk, and three turns running tunnelled 0 blocks in 0.0 s.
    !blockTries.some((l) => /FAILED|Tunnelled 0 blocks|Mined 0\b/.test(l))
  ) {
    const why = `Blocks for the Nether (${buildable} to build with): bridges, pillars and walls against blazes take them, and netherrack is not always in reach there.`;
    if (posY < 50 || /\bunder rock\b/.test(req.prompt)) return reply(`${why} Tunnel a little for stone first.`, 'blocks for the Nether', `return await tunnel('ahead', 32);`);
    if (/Blocks within \d+: [^\n]*\bstone\b/.test(req.prompt)) return reply(`${why} Mine the stone in sight first.`, 'blocks for the Nether', `return await mineBlock('stone', 48);`);
  }
  // The iron pickaxe wore out (or is about to) while diamonds are still to come: make another first,
  // as a player keeps a spare rather than find out at the diamond ore.
  const ironOrBetter = /(?:iron|diamond|netherite)_pickaxe x/.test(inventory);
  const ironWearing = /Wearing out: [^\n]*iron_pickaxe/.test(req.prompt) && !/iron_pickaxe x[2-9]|(?:diamond|netherite)_pickaxe x/.test(inventory);
  if (
    /needs an iron pickaxe or better/i.test(lastFailure) ||
    (milestone === 'diamond_pickaxe' && inventory !== '' && !ironOrBetter) ||
    (['iron_armor', 'water_bucket', 'diamond_pickaxe'].includes(milestone) && ironWearing)
  ) {
    return viaSkill(req, 'My iron pickaxe is worn out (or nearly): make another before going on, since diamonds need one.', 'iron pickaxe', S.makeIronPickaxe, 'makeIronPickaxe()');
  }
  if (/crafting one needs 8 cobblestone/i.test(lastFailure)) {
    // Walked away from the furnace (chasing animals): make another one here.
    return viaSkill(req, 'No furnace in reach and no cobblestone: mine stone and make a new furnace.', 'craft furnace', S.makeFurnace, 'makeFurnace()');
  }
  if (/No lava to fill the bucket/i.test(lastFailure)) {
    return reply('No lava within reach here: go deeper, where lava pools are common, or tunnel on.', 'find lava', [
      // Down at the lava lakes' level, on in one heading (a new random one each turn went back and
      // forth over the same 24 blocks), turning only where the way ahead is blocked.
      // Stopped by the deep dark's sculk: somewhere else altogether. By the last tunnel's own result:
      // its sculk note holds a semicolon, and a test on the whole joined text from the last semicolon
      // on never matched, so recording 84's bot, its tunnels all stopped at once by sculk 8 blocks
      // off, never went anywhere else: a turn a second, each "Tunnelled 0 blocks" four ways.
      'if (bot.entity.position.y > -45) {',
      '  const d = await digDown(-54);',
      "  return /sculk/.test(d) ? d + '; ' + (await explore('random', 48)) : d;",
      '}',
      "let last = await tunnel('ahead', 32);",
      'let r = last;',
      "for (const dir of ['north', 'east', 'south', 'west'].sort(() => Math.random() - 0.5)) {",
      '  if (!/Tunnelled [0-3] blocks/.test(last)) break;',
      '  last = await tunnel(dir, 24);',
      "  r += '; ' + last;",
      '}',
      "if (/sculk/.test(r) && /Tunnelled [0-3] blocks/.test(last)) r += '; ' + (await explore('random', 48));",
      'return r;',
    ].join('\n'));
  }
  // No way down with water on every side (the stairs went into the sea, or into a flooded cave), or a
  // tunnel on that got nowhere lately: a tunnel cannot get it out of there. Climb out and dig down
  // somewhere else, as a player leaves a spot like that. The ore bench's first iron spot, on a frozen
  // sea, went down through the ice into packed ice with the sea all round, and spent all 12 turns of
  // its run on that dig down, a tunnel "on to solid rock" that went 0 blocks, and the dig down again.
  // A side's water is "water next to", "water at" (in the cell to dig), "bubble_column at" or "water
  // below" (see stairStep): side run 16's bot, down in a flooded cave at y 55, had one side "water at"
  // and so a tunnel on first, which went 0 blocks, then the loop again.
  const wateryWayDown = /No safe way down/.test(lastFailure) && (lastFailure.match(/: (?:water next to|water at|bubble_column at|water below)\b/g) ?? []).length >= 4;
  const tunnelGotNowhere = recentActions.split('\n').slice(-6).some((l) => /\[move on\][^\n]*Tunnelled 0 blocks/.test(l));
  if (/No safe way down/.test(lastFailure) && inOverworld(req.prompt) && (wateryWayDown || tunnelGotNowhere)) {
    return reply('Water on every side down here, or nowhere to tunnel on to: climb out and dig down somewhere else.', 'move on', `return await explore('random', 48);`);
  }
  // No dry ground to dig down from but by a way down found flooded before (digDown keeps away from
  // those): further off.
  if (/No dry ground within \d+ blocks but by the flooded way down/.test(lastFailure) && inOverworld(req.prompt)) {
    return reply('Only the flooded spot to dig down from around here: go further off and dig down there.', 'move on', `return await explore('random', 48);`);
  }
  if (/No wall nearby to dig a mould|No room for a portal here|No safe way down/i.test(lastFailure)) {
    return reply('Not a good spot for this; tunnel a few blocks on to solid rock and try again.', 'move on', `return await tunnel('ahead', 6);`);
  }

  // This fortress walked over with no spawner found: look for another part of it, or another one.
  // (Plain findFortress() would stop at once at this one, and killBlazes fail again.)
  if (/Walked this fortress over/.test(lastFailure) && dimensionOf(req.prompt) === 'the_nether') {
    // Blazes seen elsewhere (another fortress, or another part of this one) and not walked over
    // since: back to them, as a player goes back to where the blazes were. Recording 89's bot, its
    // first fortress left for food, searched round a second one with no spawner for 30 minutes.
    if (blazesSeenToGoBackTo(req.prompt)) {
      return reply('No spawner in this part of the fortress, and blazes were seen elsewhere: back there for them.', 'back to the blazes', BACK_TO_BLAZES);
    }
    const dir = ['north', 'east', 'south', 'west'][Math.floor(Math.random() * 4)];
    return reply(`No spawner anywhere in this part of the fortress: travel ${dir} for another part of it or another fortress.`, 'find another fortress', `return await findFortress('${dir}');`);
  }
  if (/findFortress\(\) first/.test(lastFailure) && dimensionOf(req.prompt) === 'the_nether') {
    return reply('No fortress around here after all: travel on until one comes into sight.', 'find a nether fortress', `return await findFortress();`);
  }

  // Down a mine at iron level with none in sight, or the last call out of time (smelting the iron it
  // mined): a player mines on (mineBlock branch-mines when none shows) rather than climb out to look
  // round. Recording 89's bot, at y 8 with iron mined there a turn before, explored on "timed out"
  // and then on "no iron in sight", climbing to y 35 and then y 64, and branch-mined at y 64 for four
  // calls with none showing. Not after three calls in a row branch-mined with none showing.
  const branchedDry = recentActions
    .trim()
    .split('\n')
    .slice(-3)
    .filter((l) => /branch-mined \d+ blocks at y -?\d+ and none showed/.test(l)).length;
  const mineOnForIron =
    inOverworld(req.prompt) && posY <= 24 && posY >= -40 && /^Position: [^\n]*, under rock\)/m.test(req.prompt) &&
    (/No (?:raw_|deepslate_)?iron(?:_ore)?\b[^\n]*within 48 blocks/.test(lastFailure) || /Action timed out/.test(lastFailure)) &&
    branchedDry < 3;
  // The iron for the milestone in the bag already (raw or smelted): smelting it needs no ore in range,
  // so no digging down or exploring for more.
  const ironEnough = ironCarried(inventory) >= (milestone === 'iron_pickaxe' ? 3 : milestone === 'iron_armor' ? 8 : Infinity);
  // No iron in reach from up here (run 13: all of it under the sea): a player digs down to where
  // iron is common, y 16, rather than walk the surface looking for ore in a cliff face. Down there
  // the next search sees a 48-block ball of rock.
  if (
    /No (?:raw_|deepslate_)?iron(?:_ore)?\b[^\n]*within 48 blocks/.test(lastFailure) && inOverworld(req.prompt) && posY > 24 &&
    /(?:stone|iron|diamond|netherite)_pickaxe x/.test(inventory) && !ironEnough
  ) {
    return reply('No iron in reach from up here: dig down to iron level (y 16), where it is common, and mine it there.', 'dig down for iron', `return await digDown(16);`);
  }
  // Asked to rethink and no rule above fits: a plain model would at least try somewhere else.
  if (/^# Rethink required/m.test(req.prompt) && !nothingNearby) {
    // Down a mine, somewhere new is along a tunnel, not up at the surface (explore climbed one bot 58
    // blocks out of the mine its gold and its furnace were in).
    if (inOverworld(req.prompt) && posY < 45) {
      const way = ['north', 'east', 'south', 'west'][callIndex % 4];
      return reply(`The same plan keeps failing here; tunnel on ${way} a little, then try again.`, 'tunnel on', `return await tunnel('${way}', 12);`);
    }
    return reply('The same plan keeps failing here; move somewhere new, then try again.', 'move on', `return await explore('random', 32);`);
  }
  // Nothing of the kind in range, again and again: down a mine, go up; on the surface, go and look.
  if (/^# Rethink required/m.test(req.prompt) && inOverworld(req.prompt)) {
    if (posY < 45) return reply('Nothing of what I need down here: back up to the surface.', 'climb to the surface', `return await climbUp(64);`);
    return reply('Nothing of what I need in range: go and look somewhere new.', 'explore', `return await explore('random', 48);`);
  }

  // Sent to look elsewhere ("Try explore() first") at a stage with no rule of its own for what is
  // missing: go and look, as a model reading that would. Recording 45's bot, starting again by the
  // sea after a death, went from "hunt and cook" (no furnace, and no cobblestone for one) to "craft
  // furnace" (no stone within 48 blocks) and back, turn after turn, without moving.
  if (/Try explore\(\) first/.test(lastFailure) && inOverworld(req.prompt) && posY >= 45) {
    return reply('Nothing of what I need in range: go and look somewhere new.', 'explore', `return await explore('random', 48);`);
  }

  // Through the portal next with no bow and under 3 string, by day with the night no more than 7½
  // minutes off: up top for the night's spiders first (looking round for one in the shade meanwhile),
  // as a player short of string waits for them rather than go to the blazes with only a sword. Not in
  // the morning (a whole day's wait), nor after looks that found none. With only a sword, recording 36
  // was killed by the blazes round a spawner, and recording 54 shot none of the 12 round its walls.
  const upBeforeNightFailed = recentActions.trim().split('\n').slice(-6).some((l) => /\[up before the night\] FAILED/.test(l));
  if (
    (milestone === 'blaze_rods' || milestone === 'enter_nether') && inOverworld(req.prompt) &&
    bowWanted && tick >= 4000 && tick < 13000 && armour >= 3 && goodWeapon && noSpiders === 0 && !lastFailure
  ) {
    if ((posY < 55 || /^Position: [^\n]*, under rock\)/m.test(req.prompt)) && !upBeforeNightFailed) {
      return reply('No bow yet and short of string, with the night near: up to the open sky for its spiders before the Nether.', 'up before the night', `return await climbUp(300);`);
    }
    if (surfaceY) {
      return reply(
        'No bow yet and short of string, with the night near: stay up top for its spiders before the Nether, looking round for one in the shade meanwhile.',
        'string before the night',
        `return await getString(3);`,
      );
    }
  }
  switch (milestone) {
    case 'wood':
      if (nothingNearby) return reply('No trees nearby, so explore.', 'find trees', `return await explore('random', 48);`);
      return reply('Collect logs from the nearest tree.', 'collect logs', `return await mineBlock('log', 6);`);
    case 'crafting_table':
      return viaSkill(req, 'Turn logs into planks, then make a crafting table.', 'craft crafting table', S.makeCraftingTable, 'makeCraftingTable()');
    case 'wooden_pickaxe':
      return viaSkill(req, 'Make sticks, then a wooden pickaxe at the crafting table.', 'craft wooden pickaxe', S.craftWoodenPickaxe, 'craftWoodenPickaxe()');
    // Not with the stone in the bag already: side run 2's pickaxe broke digging down a shaft at y 12
    // with 64 cobblestone or more on it, the travel before had timed out, and it went off to explore for
    // stone, 50 blocks back up.
    case 'stone_pickaxe':
      if (nothingNearby && stoneCarried(inventory) < 3) return reply('No stone in range; explore.', 'find stone', `return await explore('random', 32);`);
      return viaSkill(req, 'Mine 3 stone with the wooden pickaxe, then craft a stone pickaxe.', 'craft stone pickaxe', S.craftStonePickaxe, 'craftStonePickaxe()');
    case 'stone_sword':
      if (nothingNearby && stoneCarried(inventory) < 2) return reply('No stone in range; explore.', 'find stone', `return await explore('random', 32);`);
      return viaSkill(req, 'A stone sword makes fights short.', 'craft stone sword', S.craftStoneSword, 'craftStoneSword()');
    case 'furnace':
      if (nothingNearby && stoneCarried(inventory) < 8) return reply('No stone in range; explore.', 'find stone', `return await explore('random', 32);`);
      return viaSkill(req, 'Mine cobblestone for a furnace.', 'craft furnace', S.makeFurnace, 'makeFurnace()');
    case 'food':
      // The animals in sight could not be got to (across water, up a cliff): look somewhere else.
      // (attack() says so too once every one in sight has been passed over as out of reach.)
      if (/No (?:cow|pig|sheep|chicken|rabbit|mooshroom) within/.test(lastFailure)) {
        return reply('The animals I can see are out of reach; look somewhere else.', 'find animals', `return await explore('random', 64);`);
      }
      return viaSkill(req, 'Hunt animals and cook the meat.', 'hunt and cook', S.huntAndCook, 'huntAndCook(2)');
    case 'torches':
      if (nothingNearby) return reply('No coal in range; explore.', 'find coal', `return await explore('random', 48);`);
      return viaSkill(req, 'Coal and sticks make torches.', 'make torches', S.makeTorches, 'makeTorches(8)');
    case 'bed':
      return viaSkill(req, 'Three wool of one colour from sheep and three planks make a bed, to sleep through the nights.', 'make a bed', S.makeBed, 'makeBed()');
    case 'iron_pickaxe':
      if (nothingNearby && !mineOnForIron && !ironEnough) return reply('No iron in range; explore.', 'find iron', `return await explore('random', 48);`);
      return viaSkill(req, 'Mine and smelt iron for an iron pickaxe.', 'iron pickaxe', S.makeIronPickaxe, 'makeIronPickaxe()');
    case 'iron_armor':
      if (nothingNearby && !mineOnForIron && !ironEnough) return reply('No iron in range; explore.', 'find iron', `return await explore('random', 48);`);
      return viaSkill(req, 'Iron chestplate and a shield.', 'iron armour', S.makeIronArmor, 'makeIronArmor()');
    case 'water_bucket': {
      // No water in range: back to water seen before (the turn scan saves "water (overworld)"), as a
      // player walks back to the lake they passed, before a random look round; twice in ten turns at
      // most. Recording 83's bot left a pool it had found and then explored the mountains for it.
      const backTries = recentActions.trim().split('\n').slice(-10).filter((l) => /\[back to water seen\]/.test(l)).length;
      if (/No water source block within/.test(lastFailure) && backTries < 2) {
        return reply('No water in range: back to the water I saw before, else explore.', 'back to water seen', [
          `const w = recall('water (overworld)');`,
          `const d = w && typeof w === 'object' && w.dimension === 'overworld' ? bot.entity.position.distanceTo(w) : Infinity;`,
          `if (d > 40 && d < 400) return (await travelTo(w.x, w.y, w.z)) + ' (back to the water seen at ' + w.x + ', ' + w.y + ', ' + w.z + ')';`,
          `return await explore('random', 48);`,
        ].join('\n'));
      }
      if (nothingNearby && !mineOnForIron) return reply('No iron or water in range; explore.', 'explore', `return await explore('random', 48);`);
      return viaSkill(req, 'A bucket of water for falls and obsidian.', 'water bucket', S.makeWaterBucket, 'makeWaterBucket()');
    }
    case 'diamond_pickaxe':
      return reply(
        'Diamonds are deep: take a crafting table and sticks along, dig down to diamond level, mine 3, then craft the pickaxe.',
        'diamond pickaxe',
        [
          `if (countItem('diamond') < 3) {`,
          `  if (bot.entity.position.y > 0) {`,
          `    if (countItem('crafting_table') === 0) {`,
          `      if (countItem('planks') < 4 && countItem('log') === 0) await mineBlock('log', 2);`,
          `      await craftItem('crafting_table', 1);`,
          `    }`,
          `    if (countItem('stick') < 2) await craftItem('stick', 4);`,
          `  }`,
          `  return await getDiamonds(3);`,
          `}`,
          `if (countItem('stick') < 2) await craftItem('stick', 4);`,
          `return await craftItem('diamond_pickaxe', 1);`,
        ].join('\n'),
      );
    case 'gold_helmet':
      return viaSkill(req, 'A golden helmet before the Nether: piglins leave a player in gold alone. The gold is close by down here.', 'gold helmet', S.makeGoldHelmet, 'makeGoldHelmet()');
    case 'obsidian':
      return replyUsing(
        req,
        'Obsidian: cast it with two buckets (lava into a mould, water on top) where lava is near.',
        'obsidian',
        [
          `if (countItem('obsidian') >= 10) return 'have ' + countItem('obsidian') + ' obsidian';`,
          `if (countItem('bucket') + countItem('water_bucket') + countItem('lava_bucket') < 2) {`,
          `  await getIronIngots(3);`,
          `  await craftItem('bucket', 1);`,
          `}`,
          `if (countItem('water_bucket') === 0) await fillBucket('water');`,
          `if (findBlocks('lava', 64, 1).length === 0 && bot.entity.position.y > -45) return await digDown(-54);`,
          `return await makeObsidian(10);`,
        ].join('\n'),
        ['getIronIngots'],
      );
    case 'nether_portal':
      return replyUsing(
        req,
        'Build the portal frame from the obsidian and light it with a flint and steel.',
        'nether portal',
        [
          `if (countItem('flint_and_steel') === 0) {`,
          `  if (countItem('iron_ingot') < 1) await getIronIngots(1);`,
          `  return await makeFlintAndSteel();`,
          `}`,
          `return await buildNetherPortal();`,
        ].join('\n'),
        ['getIronIngots'],
      );
    case 'blaze_rods':
      // killBlazes walked this part of the fortress and found no spawner it can get to, and says to try
      // another side: round it, a way each time. Side run 1's bot called killBlazes on the same floors
      // out of its reach 276 times in 15 minutes.
      if (/No blaze spawner in the part of this fortress|Walked this fortress over and found no blaze spawner/.test(lastFailure)) {
        const way = ['north', 'east', 'south', 'west'][callIndex % 4];
        return reply(`No blaze spawner I can get to in this part of the fortress: round it ${way}, then look again.`, 'round the fortress', `return await findFortress('${way}');`);
      }
      // Out of sight of the fortress it found (saved under "Places you know"): back to it, as a player
      // goes back to the fortress they know. Recording 67's bot came back from a walk toward its portal
      // 250 blocks south of its fortress and searched on south for a new one. Not while going round a
      // fortress with no spawner to be got at: then the search is for another side or another fortress.
      // Nor to one walked over lately with no spawner found (the prompt says so beside it): the
      // search for another went 111 blocks off, and the next turn walked back to it (recording 89,
      // 13 times in 30 minutes). "Blazes seen" first: a second fortress seen far off takes the saved
      // fortress's place, and the plans went back to that one, not to the blazes.
      const roundingFortress = recentActions.trim().split('\n').slice(-10).some((l) => /^Turn \d+ \[(?:round the fortress|find another fortress)\]/.test(l));
      // A place the prompt's list leaves out is not known (with no list, recall says).
      const listed = (n: string) => !/^# Places you know/m.test(req.prompt) || new RegExp(`^- ${n}: `, 'm').test(req.prompt);
      const backTo = roundingFortress ? [] : ['blazes seen', 'nether fortress'].filter((n) => listed(n) && !walkedOverPlace(req.prompt, n));
      return replyUsing(
        req,
        'Blaze rods: find a nether fortress, then fight blazes by a spawner.',
        'blaze rods',
        [
          `if (!String(bot.game.dimension).includes('nether')) {`,
          `  if (findBlocks('nether_portal', 24, 1).length) return await enterPortal();`,
          `  // Back from a death: walk back to the portal this side.`,
          `  const p = recall('nether portal (overworld)');`,
          `  if (p && typeof p === 'object') return bot.entity.position.distanceTo(p) > 6 ? await travelTo(p.x, p.y, p.z) : await enterPortal();`,
          `  // No portal this side (it was never saved): build a new one, as the first time.`,
          BUILD_PORTAL,
          `}`,
          BARTER,
          `const need = Math.max(1, 7 - countItem('blaze_rod'));`,
          `// A fortress (its blaze spawners sit among nether bricks; a bastion's spawners hold magma cubes).`,
          `if (inSight('nether_bricks', 64)) return await killBlazes(need);`,
          ...(backTo.length
            ? [
                `// Where blazes were seen, or a fortress found before, out of sight now: back to it, not a new`,
                `// search the other way.`,
                `for (const name of [${backTo.map((n) => `'${n}'`).join(', ')}]) {`,
                `  const fort = recall(name);`,
                `  if (fort && typeof fort === 'object' && fort.dimension === 'the_nether' && bot.entity.position.distanceTo(fort) > 16) return await travelTo(fort.x, fort.y, fort.z);`,
                `}`,
              ]
            : []),
          `return await findFortress();`,
        ].join('\n'),
        ['getIronIngots'],
      );
    case 'ender_pearls':
      return reply(
        'Ender pearls: endermen drop them; warped forests in the Nether are full of them.',
        'ender pearls',
        [
          `const need = Math.max(1, 12 - countItem('ender_pearl') - countItem('ender_eye'));`,
          `// By day the endermen are in the Nether's warped forests: back through the portal, if there is one.`,
          `// Deep down too, by night: the hunt looks along tunnels through the rock there (side run 9's bot, back`,
          `// at its portal at y -54, dug through deepslate for three turns, killed no enderman and wore out its`,
          `// pickaxe).`,
          `if (String(bot.game.dimension).includes('overworld') && (bot.time.timeOfDay < 12500 || bot.entity.position.y < 40)) {`,
          `  if (findBlocks('nether_portal', 24, 1).length) return await enterPortal();`,
          `  const p = recall('nether portal (overworld)');`,
          `  if (p && typeof p === 'object') return bot.entity.position.distanceTo(p) > 6 ? await travelTo(p.x, p.y, p.z) : await enterPortal();`,
          `}`,
          BARTER,
          `return await huntEndermen(need);`,
        ].join('\n'),
      );
    case 'eyes_of_ender':
      return reply(
        'Eyes of ender: a blaze rod makes 2 blaze powder; powder + pearl makes an eye.',
        'eyes of ender',
        [
          `const eyes = Math.min(countItem('ender_pearl'), countItem('blaze_powder') + 2 * countItem('blaze_rod'));`,
          `const powderNeeded = Math.max(0, eyes - countItem('blaze_powder'));`,
          `if (powderNeeded > 0) await craftItem('blaze_powder', Math.ceil(powderNeeded / 2));`,
          `return await craftItem('ender_eye', Math.min(countItem('ender_pearl'), countItem('blaze_powder')));`,
        ].join('\n'),
      );
    case 'bow_arrows':
      // Made again from the Nether (shot away at the fortress, see keepInNether): the feathers and
      // flint are on the other side of the portal.
      if (dimHere === 'the_nether')
        return reply(
          'Too few arrows left for the blazes, and nothing to make them from in the Nether: back through the portal for feathers and flint.',
          'back for arrows',
          [
            `if (findBlocks('nether_portal', 48, 1).length) return await enterPortal();`,
            `const p = recall('nether portal (the_nether)');`,
            `if (p && typeof p === 'object') return bot.entity.position.distanceTo(p) > 6 ? await travelTo(p.x, p.y, p.z) : await enterPortal();`,
            `throw new Error('Out of arrows, and no portal known this side');`,
          ].join('\n'),
        );
      return reply(
        'A bow and arrows for the End crystals: string from spiders at night, flint from gravel and feathers from chickens by day.',
        'bow and arrows',
        [
          `if (String(bot.game.dimension).includes('nether')) {`,
          `  if (findBlocks('nether_portal', 48, 1).length) return await enterPortal();`,
          `  const p = recall('nether portal (the_nether)');`,
          `  if (p && typeof p === 'object') return bot.entity.position.distanceTo(p) > 6 ? await travelTo(p.x, p.y, p.z) : await enterPortal();`,
          `}`,
          `const night = bot.time.timeOfDay > 13000 && bot.time.timeOfDay < 23000;`,
          `// In snow country chickens are few, and 32 snowballs do as well (they hit blazes and End`,
          `// crystals): a shovel digs them out of the snow, 4 to a block, as a player does there.`,
          `const snowBlocks = findBlocks('snow_block', 32, 8).length;`,
          `// On the ground, not on the trees' crowns (snowy taiga): those are left be.`,
          `const snowLayers = findBlocks('snow', 24, 32).filter((p) => Math.abs(p.y - bot.entity.position.y) <= 3).length;`,
          `const chickens = Object.values(bot.entities).some((e) => e.name === 'chicken' && e.position.distanceTo(bot.entity.position) < 48);`,
          `if (countItem('arrow') < 32 && countItem('snowball') < 32 && countItem('feather') < 8 && !chickens && (snowBlocks >= 4 || snowLayers >= 16)) {`,
          `  if (!bot.inventory.items().some((i) => i.name.endsWith('_shovel'))) {`,
          `    if (countItem('stick') < 2) await craftItem('stick', 4);`,
          `    await craftItem(countItem('cobblestone') >= 1 ? 'stone_shovel' : 'wooden_shovel', 1);`,
          `  }`,
          `  const need = 32 - countItem('snowball');`,
          `  return snowBlocks >= 4 ? await mineBlock('snow_block', need) : await mineBlock('snow', need);`,
          `}`,
          `if (countItem('bow') === 0) {`,
          `  if (countItem('string') >= 3) {`,
          `    if (countItem('stick') < 3) await craftItem('stick', 4);`,
          `    return await craftItem('bow', 1);`,
          `  }`,
          `  // Spiders are out at night; by day work on the arrows first. Near dusk with no chickens about`,
          `  // to make arrows with, look for spiders (the first are out in the shade before dark).`,
          `  const dusk = bot.time.timeOfDay > 11000 && !chickens && countItem('feather') === 0;`,
          `  if (night || dusk || countItem('arrow') >= 32) return await getString(3);`,
          `}`,
          `if (countItem('arrow') < 32) return await makeArrows(32);`,
          `return await getString(3);`,
        ].join('\n'),
      );
    case 'stronghold':
      return reply(
        'The stronghold is in the Overworld: go back through the portal if needed, then follow thrown eyes.',
        'find the stronghold',
        [
          `if (String(bot.game.dimension).includes('nether')) {`,
          `  if (findBlocks('nether_portal', 48, 1).length) return await enterPortal();`,
          `  const p = recall('nether portal (the_nether)');`,
          `  if (p && typeof p === 'object') return bot.entity.position.distanceTo(p) > 6 ? await travelTo(p.x, p.y, p.z) : await enterPortal();`,
          `  throw new Error('In the Nether with no portal known');`,
          `}`,
          `return await findStronghold();`,
        ].join('\n'),
      );
    case 'end_portal':
      return reply(
        'Fill the End portal frames with eyes of ender; short of eyes, make more, or get the pearls for them.',
        'open the end portal',
        [
          `// Away from the portal room found (gone off to look elsewhere, back from a death): back to it.`,
          `// The late-chain bench's bot, moved on 31 blocks from over its portal room, found no frame`,
          `// within 64 and explored for its last 116 turns, ending 649 blocks off.`,
          `if (!findBlocks('end_portal_frame', 64, 1).length) {`,
          `  const room = recall('stronghold portal room');`,
          `  if (room && typeof room === 'object') return await travelTo(room.x, room.y + 1, room.z);`,
          `  return await findStronghold();`,
          `}`,
          `const frames = findBlocks('end_portal_frame', 24, 12);`,
          `// findBlocks gives plain {x, y, z}: blockAt wants a Vec3.`,
          `const empty = frames.filter((p) => String(bot.blockAt(new Vec3(p.x, p.y, p.z))?.getProperties().eye) !== 'true').length;`,
          `// Every eye in hand goes in first. Then, frames still empty: more eyes from the pearls and powder`,
          `// carried, or pearls from endermen (out at night here) when there is powder for them. The chain`,
          `// run's bot found its portal 3 eyes short and tried to fill it 20 times with none.`,
          `if (frames.length && empty > 0 && countItem('ender_eye') === 0) {`,
          `  const powder = countItem('blaze_powder') + 2 * countItem('blaze_rod');`,
          `  if (countItem('ender_pearl') > 0 && powder > 0) {`,
          `    const n = Math.min(empty, countItem('ender_pearl'), powder);`,
          `    if (countItem('blaze_powder') < n) await craftItem('blaze_powder', Math.ceil((n - countItem('blaze_powder')) / 2));`,
          `    await craftItem('ender_eye', n);`,
          `    return await fillEndPortal();`,
          `  }`,
          `  if (powder > 0) return await huntEndermen(Math.min(empty, powder));`,
          `  throw new Error(\`\${empty} frames still empty, no eyes of ender left and no blaze powder for more: blaze rods come from the Nether's fortresses\`);`,
          `}`,
          `return await fillEndPortal();`,
        ].join('\n'),
      );
    case 'enter_end':
      return reply('Jump into the End portal.', 'enter the end', BACK_TO_THE_END + `\nreturn await enterPortal();`);
    case 'ender_dragon':
      return reply(
        'The dragon: shoot the end crystals first (they heal it), then hit it when it perches on the fountain.',
        'kill the dragon',
        [
          BACK_TO_THE_END,
          `const ammo = countItem('arrow') > 0 && countItem('bow') > 0 || countItem('snowball') > 0 || countItem('egg') > 0;`,
          `const crystals = Object.values(bot.entities).filter((e) => e.name === 'end_crystal').length;`,
          `if (ammo && crystals > 0) {`,
          `  const r = await destroyCrystals();`,
          `  if (!/^Destroyed 0 /.test(r)) return r;`,
          `  // None hit this turn (out of sight, or the dragon in the way): at it instead, saying so.`,
          `  return \`\${r}. Then: \${await fightDragon()}\`;`,
          `}`,
          `return await fightDragon();`,
        ].join('\n'),
      );
    case 'enter_nether':
      if (woodFar) return woodFar;
      return reply(
        'Step into the portal.',
        'enter the nether',
        [
          `if (findBlocks('nether_portal', 24, 1).length) return await enterPortal();`,
          `// Away from it (up for the bow, or back from a death): walk back to the portal this side.`,
          `const p = recall('nether portal (overworld)');`,
          `if (p && typeof p === 'object') return bot.entity.position.distanceTo(p) > 6 ? await travelTo(p.x, p.y, p.z) : await enterPortal();`,
          `return await enterPortal();`,
        ].join('\n'),
      );
    default:
      return reply('Scripted provider has no plan for this goal; look around.', 'idle', `return 'scripted provider: no plan for ${milestone}';`);
  }
};

export class ScriptedProvider implements LLMProvider {
  readonly name = 'scripted';
  private calls = 0;

  constructor(private readonly script: Script = demoScript) {}

  async complete(req: LLMRequest): Promise<LLMResponse> {
    const started = Date.now();
    const text = this.script(req, this.calls++);
    return { text, durationMs: Date.now() - started, model: 'scripted' };
  }
}
