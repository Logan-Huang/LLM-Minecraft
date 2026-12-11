// Shooting check against a real server, no LLM: does shootAt hit an end crystal with a bow, at the
// bot's level and on top of a tall pillar (where the flat shot would hit the pillar's edge)?
//
//   npm run test:shooting -- [--server-cmd server/cmd.txt]
//
// Last, a crystal in an iron cage (as on two of the End's pillars): openCage builds up beside it,
// breaks a window in the bars and comes back down, and the bot shoots it through the window.
//
// Builds a stone platform in the sky at x/z 5300 (y 200) with obsidian pillars, puts an end crystal
// on each, gives the bot a bow and arrows, and for each case shoots up to three times.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import pathfinderPkg from 'mineflayer-pathfinder';
import { openCage, shootAt } from '../../src/skills/end.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 5300, Y = 200, Z = 5300;
const Z0 = Z;
const { goals } = pathfinderPkg;

/** Crystal spots: east of the bot, `dist` blocks out, on a 3x3 obsidian pillar `height` blocks tall (0: on the platform). */
const CASES = [
  { name: 'level, 20 blocks', dist: 20, height: 0 },
  { name: 'pillar 20 high, 16 blocks out', dist: 16, height: 20 },
  { name: 'pillar 30 high, 24 blocks out', dist: 24, height: 30 },
];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Shoot${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X - 8} ${Z - 40} ${X + 40} ${Z + 40}`);
  cmd(`fill ${X - 4} ${Y} ${Z - 4} ${X + 34} ${Y} ${Z + 12} stone`);
  cmd(`fill ${X - 4} ${Y + 1} ${Z - 4} ${X + 34} ${Y + 40} ${Z + 12} air`);
  cmd(`kill @e[type=minecraft:end_crystal,x=${X},y=${Y},z=${Z},distance=..60]`);
  await sleep(1500);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y + 1} ${Z + 0.5} -90 0`);
  await Promise.race([moved, sleep(5000)]);
  cmd(`clear ${name}`);
  cmd(`give ${name} bow`);
  cmd(`give ${name} arrow 64`);
  await sleep(1500);
  let failed = 0;
  for (const c of CASES) {
    // Rebuild the spot (the last crystal's explosion may have dug into it).
    const cx = X + c.dist;
    cmd(`fill ${cx - 1} ${Y} ${Z - 1} ${cx + 1} ${Y} ${Z + 1} stone`);
    if (c.height) cmd(`fill ${cx - 1} ${Y + 1} ${Z - 1} ${cx + 1} ${Y + c.height} ${Z + 1} obsidian`);
    cmd(`setblock ${cx} ${Y + c.height + 1} ${Z} bedrock`);
    cmd(`summon end_crystal ${cx + 0.5} ${Y + c.height + 2} ${Z + 0.5} {ShowBottom:0b}`);
    await sleep(2000);
    const crystal = Object.values(bot.entities).find((e) => e.name === 'end_crystal' && Math.abs(e.position.x - (cx + 0.5)) < 1);
    if (!crystal) {
      log.fail(`${c.name}: no crystal in sight`);
      failed++;
      continue;
    }
    let shots = 0;
    let hit = false;
    for (; shots < 3 && !hit; shots++) {
      const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 30_000, log: () => {} };
      const fired = await shootAt(ctx, crystal.position.offset(0, 1, 0) as Vec3);
      if (!fired) {
        log.fail(`${c.name}: no clear shot`);
        break;
      }
      await sleep(500);
      hit = !bot.entities[crystal.id];
    }
    if (hit) log.info(`PASS ${c.name}: hit with shot ${shots}`);
    else {
      log.fail(`FAIL ${c.name}: ${shots} shots, still there`);
      failed++;
    }
  }
  // A caged crystal, as on two of the End's pillars: build up beside it, break a window in the bars,
  // come back down, and shoot it through the window from 18 blocks out.
  {
    // 8 blocks to the side, so the other pillars aren't in the line of fire.
    const cx = X + 30;
    const Z = Z0 + 8;
    const top = Y + 21; // the bedrock the crystal sits on
    cmd(`fill ${cx - 1} ${Y + 1} ${Z - 1} ${cx + 1} ${top - 1} ${Z + 1} obsidian`);
    cmd(`setblock ${cx} ${top} ${Z} bedrock`);
    for (const [x1, z1, x2, z2] of [[-2, -2, 2, -2], [-2, 2, 2, 2], [-2, -2, -2, 2], [2, -2, 2, 2]]) {
      cmd(`fill ${cx + x1!} ${top} ${Z + z1!} ${cx + x2!} ${top + 2} ${Z + z2!} iron_bars`);
    }
    cmd(`fill ${cx - 2} ${top + 3} ${Z - 2} ${cx + 2} ${top + 3} ${Z + 2} iron_bars`);
    cmd(`summon end_crystal ${cx + 0.5} ${top + 1} ${Z + 0.5} {ShowBottom:0b}`);
    cmd(`give ${name} diamond_pickaxe`);
    cmd(`give ${name} cobblestone 64`);
    await sleep(2000);
    const crystal = Object.values(bot.entities).find((e) => e.name === 'end_crystal' && Math.abs(e.position.x - (cx + 0.5)) < 1);
    const ctx = (): SkillContext => ({ bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: (...m: unknown[]) => log.info(`caged: ${m.join(" ")}`) });
    let ok = false;
    if (!crystal) log.fail('caged: no crystal in sight');
    else {
      try {
        log.info(`caged: ${await openCage(ctx(), crystal)}`);
        // As destroyCrystals does: straight out from the window, further back after a miss.
        let shots = 0;
        for (const back of [18, 24, 30]) {
          if (ok) break;
          await gotoGoal(ctx(), new goals.GoalBlock(cx - back, Y + 1, Z), 20_000);
          if (!(await shootAt(ctx(), crystal.position.offset(0, 1, 0) as Vec3))) {
            log.info(`caged: no clear shot from ${back} blocks out`);
            continue;
          }
          shots++;
          await sleep(500);
          ok = !bot.entities[crystal.id];
          if (ok) log.info(`PASS caged, pillar 20 high: window opened, hit with shot ${shots} from ${back} blocks out`);
        }
      } catch (err) {
        log.fail(`caged: ${(err as Error).message}`);
      }
    }
    if (!ok) {
      log.fail('FAIL caged, pillar 20 high');
      failed++;
    }
  }
  cmd(`forceload remove ${X - 8} ${Z - 40} ${X + 40} ${Z + 40}`);
  bot.quit();
  log.info(failed ? `${failed} of ${CASES.length + 1} failed` : `all ${CASES.length + 1} passed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
