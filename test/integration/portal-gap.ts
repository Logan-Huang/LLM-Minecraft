// Back to a Nether portal on the far side of a drop, against a real server, no LLM: enterPortal()
// called 14 blocks from a lit portal with an 8-block gap between, 10 blocks deep. Recording 62's bot,
// back for food 24 blocks from its portal across a 10-block drop, found no way there; the step into
// the portal then held the forward key from where it stood, walked it off the edge and into lava, and
// it died.
//
//   npx tsx test/integration/portal-gap.ts [--server-cmd server/cmd.txt] [--blocks 64] [--axis z|x] [--above N]
//
// --above N: the bot starts instead on one block N blocks straight over the portal (its feet N + 1
// over the portal's bottom row), air all round. Recording 69's bot, back for food, built down toward
// its portal, ran out of time 17 blocks over it and 1 across, and enterPortal found no way down.
// --blocks: netherrack carried to build with. --axis: z, the portal faces the bot (its doorways are
// on the bot's side and the far side); x, it is side on (the bot comes to its frame's edge).
//
// In the Nether at x -2600, z 2600: netherrack ground at y 70; the bot's ledge at y 80 (x -2606 to
// -2600), the gap from x -2599 to -2592, the portal's ledge at y 80 (x -2591 to -2584), the portal
// two wide and three high on it, lit. Air over all of it.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { enterPortal } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    blocks: { type: 'string', default: '64' },
    axis: { type: 'string', default: 'z' },
    above: { type: 'string', default: '0' },
  },
});
const BLOCKS = Number(values.blocks);
const AXIS = values.axis === 'x' ? 'x' : 'z';
const ABOVE = Number(values.above);
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = -2600, Z = 2600, GROUND = 70, LEDGE = 80, GAP = 8, PX = X + GAP + 5;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Port${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('difficulty peaceful');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} slow_falling 30 0 true`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X - 3} 100 ${Z}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(3000);
  const box = `${X - 10} ${GROUND} ${Z - 10} ${PX + 10} ${LEDGE + Math.max(16, ABOVE + 6)} ${Z + 10}`;
  nether(`fill ${box} air`);
  nether(`fill ${X - 10} ${GROUND} ${Z - 10} ${PX + 10} ${GROUND} ${Z + 10} netherrack`);
  nether(`fill ${X - 6} ${LEDGE} ${Z - 3} ${X} ${LEDGE} ${Z + 3} netherrack`);
  nether(`fill ${X + GAP + 1} ${LEDGE} ${Z - 4} ${PX + 4} ${LEDGE} ${Z + 4} netherrack`);
  // The frame (obsidian, 4 wide and 5 high), then the portal inside it.
  if (AXIS === 'z') {
    nether(`fill ${PX} ${LEDGE} ${Z - 2} ${PX} ${LEDGE + 4} ${Z + 1} obsidian`);
    nether(`fill ${PX} ${LEDGE + 1} ${Z - 1} ${PX} ${LEDGE + 3} ${Z} nether_portal[axis=z]`);
  } else {
    nether(`fill ${PX - 1} ${LEDGE} ${Z + 2} ${PX + 2} ${LEDGE + 4} ${Z + 2} obsidian`);
    nether(`fill ${PX} ${LEDGE + 1} ${Z + 2} ${PX + 1} ${LEDGE + 3} ${Z + 2} nether_portal[axis=x]`);
  }
  await sleep(1500);
  // Over the portal: over its bottom row's cell nearer the bot's side (z - 1 on the z axis, x on the x).
  const over = AXIS === 'z' ? [PX, Z - 1] : [PX, Z + 2];
  if (ABOVE > 0) {
    nether(`setblock ${over[0]} ${LEDGE + ABOVE} ${over[1]} netherrack`);
    await sleep(500);
    nether(`tp ${name} ${over[0]! + 0.5} ${LEDGE + ABOVE + 1} ${over[1]! + 0.5}`);
  } else nether(`tp ${name} ${X - 2.5} ${LEDGE + 1} ${Z + 0.5}`);
  await sleep(2000);
  cmd(`effect clear ${name}`);
  cmd(`give ${name} diamond_pickaxe`);
  if (BLOCKS > 0) cmd(`give ${name} netherrack ${BLOCKS}`);
  await sleep(1500);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 58_000, log: (m) => log.info(`  ${m}`) };
  const f = bot.entity.position;
  const portals = bot.findBlocks({ matching: mcData.blocksByName.nether_portal!.id, maxDistance: 32, count: 16 }).length;
  log.info(`at ${f.x.toFixed(2)}, ${f.y.toFixed(2)}, ${f.z.toFixed(2)} on ${bot.blockAt(f.floored().offset(0, -1, 0))?.name}; ${portals} portal blocks in sight; ${BLOCKS} netherrack; axis ${AXIS}`);
  const hp0 = bot.health;
  let low = hp0;
  bot.on('health', () => {
    low = Math.min(low, bot.health);
  });
  const t0 = Date.now();
  // Where it went, for a fall or a stall: a line each time the feet move half a block or more.
  let last = bot.entity.position.clone();
  const trace = setInterval(() => {
    const p = bot.entity.position;
    if (p.distanceTo(last) >= 0.5) {
      const c = bot.controlState;
      const keys = (['forward', 'back', 'left', 'right', 'jump', 'sneak', 'sprint'] as const).filter((k) => c[k]).join('+');
      log.debug(`at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)} health ${bot.health} ground ${bot.entity.onGround} keys ${keys || '-'} path ${bot.pathfinder.isMoving() ? 'moving' : '-'}`);
      last = p.clone();
    }
  }, 50);
  let res = '';
  let err = '';
  try {
    res = await enterPortal(ctx);
  } catch (e) {
    err = (e as Error).message;
  }
  clearInterval(trace);
  const p = bot.entity.position;
  const dim = String(bot.game.dimension).replace('minecraft:', '');
  const through = !dim.includes('nether');
  const fell = p.y < LEDGE && !through;
  const ok = through && low >= hp0;
  log.info(
    `${ok ? 'PASS' : 'FAIL'} portal-gap: ${through ? 'through' : 'not through'} in ${((Date.now() - t0) / 1000).toFixed(1)} s, now in ${dim} at ${p.x.toFixed(1)}, ${p.y.toFixed(2)}, ${p.z.toFixed(1)}${fell ? ' (down in the gap)' : ''}, lowest health ${low} of ${hp0}${err ? `, threw: ${err}` : `: ${res}`}`,
  );
  nether(`fill ${box} air`);
  cmd('difficulty easy');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
