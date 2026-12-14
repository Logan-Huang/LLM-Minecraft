// Down off a one-wide pillar to a blaze spawner below it, against a real server, no LLM (recording 69).
// Recording 69's bot stood walled in on a pillar of its own cobbled deepslate beside a fortress's
// spawner room, the spawner 5 to 11 blocks under it. For 2 minutes every walk to a spot beside the
// spawner failed in 1 to 3 s, and it went off and left 7 blazes there. The pillar's lowest block hung
// in the air, 9 blocks of air under it down to the fortress's bricks, the top of the stair rail beside
// it 5 blocks down: every way off was a drop of more than 3 blocks, and the pathfinder drops 3 at most.
//
//   npx tsx test/integration/pillar-camp.ts [--server-cmd server/cmd.txt] [--case walk|spawner] [--from bottom|top]
//
// The blocks round it (fixtures/pillar69.json, from the world as saved 4 minutes later) in a shell of
// netherrack at x/z 8800, the spawner left empty (no blazes) and no mobs spawning.
//   --from bottom (default): the pillar cut back to its lowest block, the bot on it, as at its last tries.
//   --from top: the pillar as saved, 16 blocks, the bot on top of it.
//   walk:    gotoGoal to recording 69's camp spot beside the spawner, 15 s, as campAt walks it. PASS if
//            it ends there (within a block), alive with 10 health or more.
//   spawner: killBlazes(1), 55 s, as the agent's actions run. PASS if it ends within 7 blocks of the
//            spawner and no more than 4 above it, alive with 10 health or more.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import pathfinderPkg from 'mineflayer-pathfinder';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import { killBlazes } from '../../src/skills/nether.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    case: { type: 'string', default: 'walk' },
    from: { type: 'string', default: 'bottom' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const inNether = (c: string) => fs.appendFileSync(cmdFile, `execute in minecraft:the_nether run ${c}\n`);
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fix = JSON.parse(fs.readFileSync(new URL('./fixtures/pillar69.json', import.meta.url), 'utf8')) as {
  origin: [number, number, number];
  palette: Record<string, string>;
  layers: string[][];
};
const [ox, oy, oz] = fix.origin;
const X0 = 8800, Z0 = 8800, Y0 = oy;
const sx = fix.layers[0]![0]!.length, sy = fix.layers.length, sz = fix.layers[0]!.length;
/** Where a block of recording 69's world is put here. */
const here = (wx: number, wy: number, wz: number) => new Vec3(X0 + wx - ox, Y0 + wy - oy, Z0 + wz - oz);
const SPAWNER = here(-1037627, 89, -487497);
const STAND = here(-1037627, 89, -487499); // where campAt walked to, beside the spawner
const PILLAR = here(-1037624, 93, -487502); // the pillar's lowest block
const TOP = here(-1037624, 108, -487502); // its top as saved

function build(): void {
  inNether(`forceload add ${X0 - 8} ${Z0 - 8} ${X0 + sx + 8} ${Z0 + sz + 8}`);
  for (let y = -3; y < sy + 3; y++) inNether(`fill ${X0 - 3} ${Y0 + y} ${Z0 - 3} ${X0 + sx + 2} ${Y0 + y} ${Z0 + sz + 2} netherrack`);
  // Row by row, runs of one block as one fill; lava last, so nothing flows while it is built.
  for (const pass of ['solid', 'lava']) {
    for (let y = 0; y < sy; y++) {
      for (let z = 0; z < sz; z++) {
        const row = fix.layers[y]![z]!;
        for (let x = 0; x < sx; ) {
          let e = x;
          while (e + 1 < sx && row[e + 1] === row[x]) e++;
          const block = fix.palette[row[x]!]!;
          if ((pass === 'lava') === block.startsWith('lava') && block !== 'netherrack') {
            inNether(`fill ${X0 + x} ${Y0 + y} ${Z0 + z} ${X0 + e} ${Y0 + y} ${Z0 + z} ${block}`);
          }
          x = e + 1;
        }
      }
    }
  }
  // As at its last tries: the pillar down to its lowest block, the bot on that (what is over it in
  // the saved world was put up 4 minutes later, when it left).
  if (values.from !== 'top') inNether(`fill ${PILLAR.x - 1} ${PILLAR.y + 1} ${PILLAR.z - 1} ${PILLAR.x + 1} ${TOP.y + 2} ${PILLAR.z + 1} air`);
  inNether(`kill @e[type=!player,x=${X0 + 20},y=${Y0 + 20},z=${Z0 + 20},distance=..48]`);
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Pillar${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd('gamerule spawn_mobs false');
  cmd(`gamemode survival ${name}`);
  build();
  await sleep(3000);
  const start = values.from === 'top' ? TOP.offset(0, 1, 0) : PILLAR.offset(0, 1, 0);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  inNether(`tp ${name} ${start.x + 0.5} ${start.y} ${start.z + 0.5}`);
  await Promise.race([moved, sleep(8000)]);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  for (const item of ['stone_pickaxe', 'stone_sword', 'shield', 'cobbled_deepslate 88', 'cobblestone 11', 'cooked_beef 8', 'golden_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'bow']) cmd(`give ${name} ${item}`);
  cmd(`effect give ${name} instant_health 1 10`);
  cmd(`effect give ${name} saturation 1 10`);
  await bot.waitForChunksToLoad();
  await sleep(2500);
  for (const piece of ['golden_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']) {
    const it = bot.inventory.items().find((i) => i.name === piece);
    if (it) await bot.equip(it, piece === 'golden_helmet' ? 'head' : piece === 'iron_chestplate' ? 'torso' : piece === 'iron_leggings' ? 'legs' : 'feet').catch(() => {});
  }
  const shield = bot.inventory.items().find((i) => i.name === 'shield');
  if (shield) await bot.equip(shield, 'off-hand').catch(() => {});
  log.info(`at ${bot.entity.position.floored()} (start ${start}), health ${bot.health}, on ${bot.blockAt(bot.entity.position.offset(0, -1, 0))?.name}; spawner ${SPAWNER} is a ${bot.blockAt(SPAWNER)?.name}`);
  let lowest = bot.health;
  const onHealth = () => {
    lowest = Math.min(lowest, bot.health);
  };
  bot.on('health', onHealth);
  let died = false;
  bot.once('death', () => {
    died = true;
  });
  const t0 = Date.now();
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + 55_000, log: (m) => log.info(`  ${m}`) };
  let result = '';
  try {
    if (values.case === 'spawner') result = String(await killBlazes(ctx, 1));
    else {
      await gotoGoal(ctx, new goals.GoalBlock(STAND.x, STAND.y, STAND.z), 15_000);
      result = 'walked';
    }
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  bot.removeListener('health', onHealth);
  const feet = bot.entity.position.floored();
  const ok =
    !died && bot.health >= 10 && (values.case === 'spawner' ? feet.distanceTo(SPAWNER) <= 7 && feet.y - SPAWNER.y <= 4 : feet.distanceTo(STAND) <= 1);
  log.info(`${ok ? 'PASS' : 'FAIL'} ${values.case} from the ${values.from}: ${result.slice(0, 300)}; at ${feet} (stand ${STAND}, spawner ${SPAWNER}) after ${((Date.now() - t0) / 1000).toFixed(1)} s, health ${bot.health.toFixed(1)} (lowest ${lowest.toFixed(1)})${died ? ', died' : ''}`);
  cmd(`forceload remove all`);
  bot.quit();
  await sleep(500);
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
