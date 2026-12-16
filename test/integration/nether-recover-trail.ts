// Back for gear dropped in the Nether along the bot's own winding tunnel, against a real server, no
// LLM: recording 85's bot died by a blaze spawner 1270 blocks from its portal; its way out there had
// been a winding tunnel, some 900 blocks of it dug, two diamond pickaxes worn out on the way. Back
// through the portal with a stone pickaxe, its way back joined its trail at the far end, each
// waypoint "took too long to decide", and the legs after set off digging a new tunnel straight at it.
// The test, a stand-in for that: a portal on a glass platform in the Overworld sky, the portal it
// links to in a landing inside a block of solid netherrack, and an L of tunnel two high from the
// landing, ARM blocks east and ARM north (320 along, 226 in a straight line at ARM 160). The bot goes
// through with an iron sword, chestplate, shield and bow, walks out along the tunnel (its trail),
// dies at the end, respawns by the Overworld portal and is given a stone pickaxe, 16 cobblestone and
// bread. Then recoverItems is called up to `--calls` times, 60 s each. No reflexes.
//   PASS if the bot has the sword and chestplate back, having broken 10 blocks of rock or fewer.
// `--mode travel`: back to a place it found on an earlier visit. The bot walks out to the tunnel's
// end and back to the landing, goes through to the Overworld and back in (as a player who went back
// for food), is given a stone pickaxe and 16 cobblestone, and travelTo the tunnel's end is called
// up to `--calls` times, 60 s each.
//   PASS if the bot is within 4 blocks of the tunnel's end, having broken 10 blocks of rock or fewer.
//   npx tsx test/integration/nether-recover-trail.ts --server-cmd server3/cmd.txt [--mode travel] [--x 2400 --z -2400 --arm 160]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import mineflayerPathfinder from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import * as deathSpots from '../../src/bot/deathSpot.js';
import { inventoryCounts } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { DeathTracker } from '../../src/reflex/deaths.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import { travelTo } from '../../src/skills/endgame.js';
import { enterPortal } from '../../src/skills/progression.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = mineflayerPathfinder;
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    x: { type: 'string', default: String(2400 + 64 * Math.floor(Math.random() * 20)) },
    z: { type: 'string', default: '-2400' },
    arm: { type: 'string', default: '160' },
    calls: { type: 'string', default: '4' },
    mode: { type: 'string', default: 'recover' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = Number(values.x), Z = Number(values.z), ARM = Number(values.arm), CALLS = Number(values.calls);
const TRAVEL = values.mode === 'travel';
const FLOOR = 50; // the landing's and the tunnel's floor is at y 49, the bot's feet at y 50
const W = X - 8, E = X + ARM + 8, N = Z - ARM - 8, S = Z + 8; // the block of rock
const OX = X * 8, OZ = Z * 8; // the Overworld portal: it links to the Nether one at X, Z
const SPAWN = { x: OX + 1, y: 101, z: OZ + 8 };
const GEAR = ['iron_sword', 'iron_chestplate', 'shield', 'bow'];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Rtrl${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const records: string[] = [];
  new DeathTracker(bot, {
    turn: () => 0,
    record: (d) => records.push(`${d.cause} at ${d.position}, lost ${d.lost}`),
    note: () => {},
    log: (t) => log.info(t),
  });
  const age = (deathSpots as Record<string, unknown>).ageDeathSpot as ((b: typeof bot) => void) | undefined;
  const ager = setInterval(() => age?.(bot), 250);
  cmd(`gamemode survival ${name}`);
  cmd(`gamerule keep_inventory false`);
  cmd(`time set day`);
  cmd(`clear ${name}`);
  // The Overworld side: a glass platform in the sky with a lit portal, the spawn point by it.
  cmd(`forceload add ${OX - 16} ${OZ - 16} ${OX + 16} ${OZ + 16}`);
  cmd(`fill ${OX - 6} 100 ${OZ - 6} ${OX + 9} 108 ${OZ + 12} air`);
  cmd(`fill ${OX - 6} 100 ${OZ - 6} ${OX + 9} 100 ${OZ + 12} glass`);
  cmd(`fill ${OX} 100 ${OZ} ${OX + 3} 104 ${OZ} obsidian`);
  cmd(`fill ${OX + 1} 101 ${OZ} ${OX + 2} 103 ${OZ} nether_portal[axis=x]`);
  cmd(`spawnpoint ${name} ${SPAWN.x} ${SPAWN.y} ${SPAWN.z}`);
  // The Nether side: the block of netherrack (fills are capped at 32,768 blocks), the landing with
  // its portal, the L of tunnel, glass under it all (nothing spawns on glass).
  nether(`forceload add ${W} ${N} ${E} ${S}`);
  await sleep(5000);
  const rows = Math.floor(32_768 / ((E - W + 1) * 29));
  for (let z = N; z <= S; z += rows) nether(`fill ${W} 38 ${z} ${E} 66 ${Math.min(z + rows - 1, S)} netherrack`);
  await sleep(2000);
  nether(`fill ${X - 3} ${FLOOR} ${Z - 3} ${X + 6} ${FLOOR + 3} ${Z + 3} air`);
  nether(`fill ${X - 3} ${FLOOR - 1} ${Z - 3} ${X + 6} ${FLOOR - 1} ${Z + 3} glass`);
  nether(`fill ${X} ${FLOOR - 1} ${Z} ${X + 3} ${FLOOR + 3} ${Z} obsidian`);
  nether(`fill ${X + 1} ${FLOOR} ${Z} ${X + 2} ${FLOOR + 2} ${Z} nether_portal[axis=x]`);
  nether(`fill ${X + 6} ${FLOOR} ${Z + 2} ${X + ARM} ${FLOOR + 1} ${Z + 2} air`);
  nether(`fill ${X + 6} ${FLOOR - 1} ${Z + 2} ${X + ARM} ${FLOOR - 1} ${Z + 2} glass`);
  nether(`fill ${X + ARM} ${FLOOR} ${Z - ARM} ${X + ARM} ${FLOOR + 1} ${Z + 2} air`);
  nether(`fill ${X + ARM} ${FLOOR - 1} ${Z - ARM} ${X + ARM} ${FLOOR - 1} ${Z + 2} glass`);
  await sleep(2000);
  nether(`kill @e[type=!player,x=${W},y=38,z=${N},dx=${E - W},dy=28,dz=${S - N}]`);
  nether(`forceload remove ${W} ${N} ${E} ${S}`);
  // The server runs the commands in turn, the fills above for some seconds at ARM 160: the bot is
  // where it is sent once they are all done.
  cmd(`tp ${name} ${OX + 1.5} 101 ${OZ + 4.5}`);
  const spot = new Vec3(OX + 1.5, 101, OZ + 4.5);
  for (let t = 0; t < 180 && bot.entity.position.distanceTo(spot) > 3; t++) await sleep(500);
  for (const item of [...GEAR, 'bread 8']) cmd(`give ${name} ${item}`);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const ctx = (ms: number): SkillContext => ({ bot, mcData, signal: new AbortController().signal, deadline: Date.now() + ms, log: (m) => log.info(`  ${m}`) });
  const rel = (p: Vec3) => `${(p.x - X).toFixed(1)},${p.y.toFixed(1)},${(p.z - Z).toFixed(1)}`;

  // Through the portal and out along the tunnel to its end, as the bot came: its trail. No digging.
  log.info(await enterPortal(ctx(45_000)).catch((e) => `enterPortal threw: ${(e as Error).message}`));
  const inNether = String(bot.game.dimension).includes('nether');
  const moves = bot.pathfinder.movements as unknown as { canDig: boolean };
  moves.canDig = false;
  const outLegs: [number, number][] = [[6, 2]];
  for (let d = 40; d < ARM; d += 40) outLegs.push([d, 2]);
  outLegs.push([ARM, 2]);
  for (let d = 40; d < ARM + 2; d += 40) outLegs.push([ARM, 2 - d]);
  outLegs.push([ARM, -ARM]);
  for (const [dx, dz] of outLegs) {
    await gotoGoal(ctx(60_000), new goals.GoalBlock(X + dx, FLOOR, Z + dz), 50_000).catch((e: Error) => log.info(`  walk out: ${e.message}`));
  }
  moves.canDig = true;
  const end = new Vec3(X + ARM + 0.5, FLOOR, Z - ARM + 0.5);
  const there = inNether && bot.entity.position.distanceTo(end) < 3;
  log.info(`in the Nether: ${inNether}, at ${rel(bot.entity.position)} (${there ? 'at the tunnel end' : 'NOT at the tunnel end'})`);
  if (!there) {
    log.info(`NO VERDICT nether-recover-trail: the walk out did not get to the end of the tunnel`);
    bot.quit();
    setTimeout(() => process.exit(2), 300);
    return;
  }
  if (TRAVEL) return travelBack(bot, ctx, rel, end, outLegs);
  const respawned = once(bot as unknown as NodeJS.EventEmitter, 'spawn');
  cmd(`kill ${name}`);
  await Promise.race([respawned, sleep(10_000)]);
  await sleep(3000);
  log.info(`respawned in ${bot.game.dimension} at ${bot.entity.position.floored()}; death: ${records.join(' / ') || 'not recorded'}`);
  for (const item of ['stone_pickaxe', 'cobblestone 16', 'bread 8']) cmd(`give ${name} ${item}`);
  await sleep(2000);

  // Blocks of the rock broken, by any means, and the pickaxe's wear.
  let dug = 0;
  bot.on('blockUpdate', (old, now) => {
    if (old?.name === 'netherrack' && now && /air$/.test(now.name)) dug++;
  });
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
  });
  const pickUses = () => {
    const p = bot.inventory.items().find((i) => i.name.endsWith('_pickaxe'));
    return p ? `${p.name} ${p.maxDurability - (p.durabilityUsed ?? 0)} uses left` : 'no pickaxe';
  };
  const recover = new SkillRegistry().get('recoverItems')!;
  const results: string[] = [];
  const t0 = Date.now();
  for (let call = 1; call <= CALLS && deathSpots.deathSpot(bot) && !deaths; call++) {
    if (String(bot.game.dimension).includes('nether')) nether(`kill @e[type=!player,type=!item,x=${W},y=38,z=${N},dx=${E - W},dy=28,dz=${S - N}]`);
    const started = Date.now();
    let r: string;
    try {
      r = String(await recover.run(ctx(60_000)));
    } catch (e) {
      r = `threw: ${(e as Error).message}`;
    }
    results.push(r);
    log.info(`  recoverItems ${call} (${((Date.now() - started) / 1000).toFixed(1)} s): at ${rel(bot.entity.position)}, ${dug} blocks broken, ${pickUses()} | ${r.slice(0, 300)}`);
    if (!/call recoverItems\(\) again/.test(r)) break;
  }
  const have = inventoryCounts(bot);
  const back = GEAR.filter((n) => (have[n] ?? 0) > 0 || bot.inventory.slots.some((s) => s?.name === n));
  const pass = back.includes('iron_sword') && back.includes('iron_chestplate') && dug <= 10 && !deaths;
  log.info(`${pass ? 'PASS' : 'FAIL'} nether-recover-trail: got back ${back.join(', ') || 'nothing'}, ${dug} blocks broken, ${pickUses()}, ${results.length} calls, deaths ${deaths}, ${Math.round((Date.now() - t0) / 1000)} s, at ${rel(bot.entity.position)}`);
  clearInterval(ager);
  nether(`kill @e[type=item,x=${W},y=38,z=${N},dx=${E - W},dy=28,dz=${S - N}]`);
  cmd(`forceload remove ${OX - 16} ${OZ - 16} ${OX + 16} ${OZ + 16}`);
  bot.quit();
  setTimeout(() => process.exit(pass ? 0 : 1), 300);
}

/**
 * `--mode travel`: back along the tunnel to the landing, through to the Overworld and back, then
 * travelTo the tunnel's end.
 */
async function travelBack(bot: Awaited<ReturnType<typeof createAgentBot>>['bot'], ctx: (ms: number) => SkillContext, rel: (p: Vec3) => string, end: Vec3, outLegs: [number, number][]) {
  const moves = bot.pathfinder.movements as unknown as { canDig: boolean };
  moves.canDig = false;
  for (const [dx, dz] of [...outLegs.slice(0, -1).reverse(), [4, 2] as [number, number]]) {
    await gotoGoal(ctx(60_000), new goals.GoalBlock(X + dx, FLOOR, Z + dz), 50_000).catch((e: Error) => log.info(`  walk back: ${e.message}`));
  }
  moves.canDig = true;
  log.info(`back at the landing: ${rel(bot.entity.position)}`);
  log.info(await enterPortal(ctx(45_000)).catch((e) => `enterPortal (out) threw: ${(e as Error).message}`));
  const out = !String(bot.game.dimension).includes('nether');
  await sleep(3000);
  log.info(await enterPortal(ctx(45_000)).catch((e) => `enterPortal (in) threw: ${(e as Error).message}`));
  const back = String(bot.game.dimension).includes('nether') && bot.entity.position.distanceTo(new Vec3(X + 2, FLOOR, Z)) < 8;
  log.info(`out to the Overworld: ${out}; back in by the landing: ${back}, at ${rel(bot.entity.position)}`);
  if (!out || !back) {
    log.info(`NO VERDICT nether-recover-trail (travel): the trip through the portal and back failed`);
    bot.quit();
    setTimeout(() => process.exit(2), 300);
    return;
  }
  for (const item of ['stone_pickaxe', 'cobblestone 16']) cmd(`give ${bot.username} ${item}`);
  await sleep(2000);
  let dug = 0;
  bot.on('blockUpdate', (old, now) => {
    if (old?.name === 'netherrack' && now && /air$/.test(now.name)) dug++;
  });
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
  });
  const t0 = Date.now();
  let calls = 0;
  for (let call = 1; call <= CALLS && !deaths && bot.entity.position.distanceTo(end) >= 4; call++) {
    nether(`kill @e[type=!player,type=!item,x=${W},y=38,z=${N},dx=${E - W},dy=28,dz=${S - N}]`);
    const started = Date.now();
    let r: string;
    try {
      r = await travelTo(ctx(60_000), end.x, end.y, end.z);
    } catch (e) {
      r = `threw: ${(e as Error).message}`;
    }
    calls = call;
    log.info(`  travelTo ${call} (${((Date.now() - started) / 1000).toFixed(1)} s): at ${rel(bot.entity.position)}, ${dug} blocks broken | ${r.slice(0, 300)}`);
  }
  const off = bot.entity.position.distanceTo(end);
  const pass = off < 4 && dug <= 10 && !deaths;
  log.info(`${pass ? 'PASS' : 'FAIL'} nether-recover-trail (travel): ${off.toFixed(1)} blocks from the tunnel's end, ${dug} blocks broken, ${calls} calls, deaths ${deaths}, ${Math.round((Date.now() - t0) / 1000)} s, at ${rel(bot.entity.position)}`);
  cmd(`forceload remove ${OX - 16} ${OZ - 16} ${OX + 16} ${OZ + 16}`);
  bot.quit();
  setTimeout(() => process.exit(pass ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
