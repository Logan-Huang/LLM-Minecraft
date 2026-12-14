// The fortress search at the end of its own tunnel, against a real server, no LLM: recording 40's bot,
// blocked at the end of a tunnel through the Nether's rock, turned back along it and went to and fro
// along one line 190 blocks long for four turns. Here findFortress('west') tunnels west through
// netherrack until a wall 50 blocks on stops it, finds a wall north of the tunnel too, and has to turn
// south into rock it has not searched, not back east along its own tunnel.
//
//   npm run test:fortress-trail -- [--server-cmd server/cmd.txt]
//
// In the Nether, y 60, at the first of a few spots with no fortress bricks within 140 blocks (one
// stands 90 blocks from x/z 7800): netherrack 97 x 37 x 14, a wall of bedrock across it 50 blocks west
// of the bot and one along the north side of the tunnel's line, 2 blocks off it, both shut in rock.
// The walls were lava until the tunnel learned to put a block in lava beside its way: then it went
// through the wall, a block thick, and on west (256 blocks), the code before it too (405).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { findFortress } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const Y = 60;
const SPOTS = [
  [7800, 7800],
  [-7800, -7800],
  [-7800, 7800],
  [7800, -7800],
  [9600, 9600],
  [-9600, -9600],
  [9600, -9600],
  [-9600, 9600],
] as const;
const BRICKS = ['nether_bricks', 'nether_brick_fence', 'nether_brick_stairs', 'cracked_nether_bricks', 'chiseled_nether_bricks'];

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Trail${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  // A spot with no fortress in sight, looked for as a spectator high over each.
  const bricks = BRICKS.map((b) => mcData.blocksByName[b]?.id).filter((id): id is number => id !== undefined);
  cmd(`gamemode spectator ${name}`);
  let X = 0, Z = 0;
  for (const [x, z] of SPOTS) {
    nether(`tp ${name} ${x} 100 ${z}`);
    await sleep(1500);
    for (let i = 0; i < 100 && !/nether/.test(String(bot.game?.dimension ?? '')); i++) await sleep(100);
    await bot.waitForChunksToLoad();
    // Until the ground 120 blocks off each way has come in: 3 s was not enough to see a fortress 100
    // blocks off, which the run after saw from the same spot.
    const edges = [[120, 0], [-120, 0], [0, 120], [0, -120]].map(([dx, dz]) => new Vec3(x + dx!, 60, z + dz!));
    for (let i = 0; i < 150 && !edges.every((p) => bot.blockAt(p)); i++) await sleep(100);
    await sleep(2000);
    const seen = bot.findBlocks({ matching: bricks, maxDistance: 140, count: 1 });
    log.info(`spot ${x}, ${z}: ${seen.length ? `fortress bricks at ${seen[0]}` : 'no fortress in sight'}`);
    if (!seen.length) {
      X = x;
      Z = z;
      break;
    }
  }
  if (!X) {
    log.info('FAIL fortress-trail: every spot has a fortress in sight');
    bot.quit();
    setTimeout(() => process.exit(1), 300);
    return;
  }
  nether(`forceload add ${X - 70} ${Z - 20} ${X + 60} ${Z + 50}`);
  // Rock, in two fills (one may change at most 32768 blocks), then the walls shut inside it.
  nether(`fill ${X - 54} ${Y - 6} ${Z - 4} ${X + 42} ${Y} ${Z + 32} netherrack`);
  nether(`fill ${X - 54} ${Y + 1} ${Z - 4} ${X + 42} ${Y + 7} ${Z + 32} netherrack`);
  nether(`fill ${X - 50} ${Y - 5} ${Z - 3} ${X - 50} ${Y + 6} ${Z + 31} bedrock`);
  nether(`fill ${X - 53} ${Y - 5} ${Z - 2} ${X + 41} ${Y + 6} ${Z - 2} bedrock`);
  nether(`fill ${X} ${Y} ${Z} ${X} ${Y + 1} ${Z} air`);
  nether(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..80]`);
  cmd(`clear ${name}`);
  cmd(`give ${name} diamond_pickaxe`);
  cmd(`give ${name} netherrack 64`);
  cmd(`give ${name} cooked_beef 8`);
  await sleep(1500);
  // Into the tunnel still a spectator, then survival: switched over first where it hovered, a bot
  // over a lava lake caught fire there and burned to death after the move.
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await sleep(500);
  cmd(`gamemode survival ${name}`);
  cmd(`effect clear ${name}`);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 150_000, log: (m) => log.info(`  ${m}`) };
  let died = false;
  bot.on('death', () => {
    died = true;
  });
  const t0 = Date.now();
  let out = '';
  try {
    out = await findFortress(ctx, 'west');
  } catch (e) {
    out = `threw: ${(e as Error).message}`;
  }
  const p = bot.entity.position;
  const south = p.z - Z;
  const west = X - p.x;
  // Into new rock to the south, not back east along the tunnel.
  const ok = !/fortress is in sight|Reached/.test(out) && south >= 6 && west >= 30 && !died;
  log.info(`${ok ? 'PASS' : 'FAIL'} fortress-trail: ${out} | ${died ? 'died; ' : ''}at (${Math.floor(p.x)}, ${Math.floor(p.y)}, ${Math.floor(p.z)}), ${Math.round(west)} west and ${Math.round(south)} south of the start, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  nether(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..80]`);
  nether(`forceload remove ${X - 70} ${Z - 20} ${X + 60} ${Z + 50}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
