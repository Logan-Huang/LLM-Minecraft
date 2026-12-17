// A walk out of rock with no pickaxe, against a real server, no LLM: as recording 39's bot was, its
// stone pickaxe broken at y 60 with the trees at y 72.
//
//   npm run test:pit-out -- [--server-cmd server/cmd.txt] [--far]
//     [--mode tower|punch|logs|cave|cavex|ore|vein|lavafuel|down|up|pond|aquifer|lake|portal]
//
// tower: an open shaft one block wide, 8 deep, the bot at the bottom with 40 cobblestone and nothing
//   else to build with. A player builds up out of it; the pathfinder kept cobblestone for tools only.
// punch: a pocket in stone, 3 blocks of stone over the bot's head, nothing in its bag. A player
//   punches a way up (7.5 s a block); a walk stopped each step 25 s in, three blocks dug.
// logs: the same pocket, with oak logs standing on top 3 blocks off and 40 cobblestone, and a call
//   to mine 2 logs. The pathfinder found no way, its goto took the empty plan for arrival, and
//   collectBlock "dug" the logs from the pocket, out of reach: none broke, six turns running.
// cave: a cave 5 blocks across and 3 high, 6 blocks of stone over it, oak logs standing on top,
//   nothing in the bag, and up to six calls to mine 2 logs. Recording 42's bot, back from a death with
//   nothing, in a cave under a hill with the trees 20 blocks up, had every walk "No path to the
//   goal!" (no way in 96 places without digging rock by hand): its last 339 turns, under 5 minutes.
// cavex: the cave under a plain of stone 40 blocks each way (a hill top to walk off on), with up to
//   six calls to explore instead: out on top, alive.
// ore: the same pocket with a stone pickaxe, an iron ore 5 blocks east at the bot's feet (--far: 10),
//   seen down a slot one block high at eye level, and a call to mine it. Recording 40's walk looked
//   for a spot that saw such an ore now, found none in the rock, and spent 30 s digging two blocks
//   a plan toward it. (Until the code of 17 December the ore was shut in the stone 5 east and 3
//   south, 10 and 8 with --far, found through the rock; ore is now looked for only in sight.)
// vein: the same pocket one block longer to the east, with a stone pickaxe, five iron ores touching 2
//   to 4 blocks east (the first in sight in the pocket's end), one more on its own 6 blocks west, and a call for 2 iron. Recording 40 mined the iron it lacked and left
//   two more ores touching it, then came back for them 3 minutes later.
// lavafuel: the same pocket with a stone pickaxe, a furnace, an empty bucket, one raw iron and
//   nothing to burn, a way 2 blocks east to a lava source in a hole, and a call to smelt the iron.
//   Recording 40, by its portal at y -59 with gold to smelt and a bucket, climbed for wood twice.
// down: in a lump 17 blocks across and 69 deep, the same pocket with a stone pickaxe, a pocket 60
//   blocks under it and 7 across, and a call to travel there. Recording 40, 114 blocks over its
//   portal and 7 across, took 2½ minutes to get back to it through the rock.
// up: down the other way: the bot in the pocket 60 blocks down, a stone pickaxe, and a call to
//   travel to the pocket on top. Recording 42, at y -31 with sheep seen at y 93 and 16 blocks across,
//   spent 6 minutes on walks through the rock, 2 to 7 blocks a turn.
// pond: down, with the bot in a flooded shaft 6 deep under a pond 7 across and 2 deep on top of the
//   lump, open to the sky. Recording 40, back from a death for its portal 120 blocks under a pond,
//   spent four turns in the pond: "No safe way down ... water" each time.
// portal: the same pocket with a lit nether portal south of it, its bottom row a block below the
//   bot's feet, and a call to enterPortal. Recording 40, back by its portal from a death, stood by its
//   middle row (the nearest portal block) for three and a half minutes: "Found no way there".
// aquifer: the same pocket with a stone pickaxe and a bucket, a covered pocket of water in the stone
//   two blocks east (x+3..4, feet and head high), and a call to fill the bucket. Recording 40's bot,
//   in its mine by such a pocket, scooped through the rock at four sources: nothing happened.
// lake: the same pocket in a lump 33 across, with a stone pickaxe and 16 cobblestone, 2 blocks of stone over it, then a
//   lake 4 deep over the whole lump (a rim of stone round it), and a call to climb up. Recording 40,
//   climbing out of its mine for a bow, found water every way up at y 55 and set the bow aside.
// Passes if a walk to a spot on top gets there (logs: if a log is in the bag; ore: raw iron; vein:
//   five raw iron, the lone ore left; lavafuel: an iron ingot and the bucket back; down: within 4
//   blocks of the place, and pond and up too; aquifer: a water bucket; lake: at the lake's top, alive;
//   portal: in the Nether).
//
// Builds a lump of stone in the sky at x/z 7600 (y 170 up).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import pathfinderPkg from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { gotoGoal } from '../../src/skills/helpers.js';
import { explore, mineBlock, smeltItem } from '../../src/skills/base.js';
import { travelTo } from '../../src/skills/endgame.js';
import { fillBucket } from '../../src/skills/advanced.js';
import { climbUp, enterPortal } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { goals } = pathfinderPkg;
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    mode: { type: 'string', default: 'tower' },
    far: { type: 'boolean', default: false },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tower = values.mode === 'tower';
const logs = values.mode === 'logs';
const ore = values.mode === 'ore';
const aquifer = values.mode === 'aquifer';
const vein = values.mode === 'vein';
const lavafuel = values.mode === 'lavafuel';
const pond = values.mode === 'pond';
const up = values.mode === 'up';
const down = values.mode === 'down' || pond || up;
const lake = values.mode === 'lake';
const cavex = values.mode === 'cavex';
const cave = values.mode === 'cave' || cavex;
const portal = values.mode === 'portal';
// down: the place to go, 60 blocks under the bot and 7 across, as the portal in recording 40 was
// (114 under it there).
const DOWN = [5, -60, 5];
// vein: five iron ores touching, from 2 to 4 blocks east, and one more 6 blocks the other way.
const VEIN = [[2, 0, 0], [3, 0, 0], [3, 1, 0], [3, 0, 1], [4, -1, 1]];
const OTHER = [-5, 0, -3];
// ore: rock on all sides as far as a search goes in 10 s (a lump 6 blocks round ran out of places to
// look and the walk dug on toward the ore anyway, as in no real mine).
// ore: where the ore is from the bot (--far: 10 east; until the code of 17 December 10 east and 8
// south, 13 blocks, as in recording 40, which the slot cannot show).
const [OX, OZ] = values.far ? [10, 0] : [5, 0];
const C = 7600, FEET = 172, TOP = tower ? FEET + 7 : lake || cave ? FEET + 8 : FEET + 4, R = ore || lake ? 16 : down ? 8 : 6;
const BOTTOM = down ? FEET - 64 : ore ? FEET - 10 : FEET - 2;
// cavex: one layer of stone level with the top, 40 blocks each way; the chunks under it kept loaded.
const PLAIN = cavex ? 40 : 0;
const FL = Math.max(R, PLAIN) + 2;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Pit${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
  });
  cmd(`forceload add ${C - FL} ${C - FL} ${C + FL} ${C + FL}`);
  if (PLAIN) cmd(`fill ${C - PLAIN} ${TOP} ${C - PLAIN} ${C + PLAIN} ${TOP} ${C + PLAIN} stone`);
  cmd(`fill ${C - R} ${BOTTOM} ${C - R} ${C + R} ${TOP} ${C + R} stone`);
  // The cave modes run for minutes: by day, with nothing hostile about (two cavex runs were killed
  // at night out on the dark plain, by a skeleton and by a spider, and woke at the world spawn).
  if (cave) {
    cmd('time set 1000');
    cmd(`kill @e[type=!player,x=${C - FL},y=${BOTTOM - 4},z=${C - FL},dx=${2 * FL},dy=${TOP + 12 - BOTTOM},dz=${2 * FL}]`);
  }
  cmd(`fill ${C - R} ${TOP + 1} ${C - R} ${C + R} ${TOP + 6} ${C + R} air`);
  // tower: the shaft open to the sky; punch: a pocket two high, stone over it.
  cmd(`fill ${C} ${FEET} ${C} ${C} ${tower ? TOP : FEET + 1} ${C} air`);
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  if (tower || logs) cmd(`give ${name} cobblestone 40`);
  if (logs || cave) cmd(`fill ${C + 3} ${TOP + 1} ${C} ${C + 3} ${TOP + 3} ${C} oak_log`);
  if (cave) cmd(`fill ${C - 2} ${FEET} ${C - 2} ${C + 2} ${FEET + 2} ${C + 2} air`);
  if (ore) {
    cmd(`give ${name} stone_pickaxe 1`);
    cmd(`fill ${C + 1} ${FEET + 1} ${C} ${C + OX} ${FEET + 1} ${C} air`);
    cmd(`setblock ${C + OX} ${FEET} ${C + OZ} iron_ore`);
  }
  if (vein) {
    cmd(`give ${name} stone_pickaxe 1`);
    cmd(`fill ${C + 1} ${FEET} ${C} ${C + 1} ${FEET + 1} ${C} air`);
    for (const [x, y, z] of [...VEIN, OTHER]) cmd(`setblock ${C + x!} ${FEET + y!} ${C + z!} iron_ore`);
  }
  if (lavafuel) {
    for (const item of ['stone_pickaxe', 'furnace', 'bucket', 'raw_iron']) cmd(`give ${name} ${item} 1`);
    cmd(`fill ${C + 1} ${FEET} ${C} ${C + 3} ${FEET + 1} ${C} air`);
    cmd(`setblock ${C + 3} ${FEET - 1} ${C} lava`);
  }
  if (down) {
    cmd(`give ${name} stone_pickaxe 1`);
    cmd(`fill ${C + DOWN[0]!} ${FEET + DOWN[1]!} ${C + DOWN[2]!} ${C + DOWN[0]!} ${FEET + DOWN[1]! + 1} ${C + DOWN[2]!} air`);
  }
  if (pond) {
    // The pond on top (its banks a step over the water), and the shaft under it full of water from
    // 3 below the bot's feet up to the pond's floor.
    cmd(`fill ${C - 3} ${TOP - 1} ${C - 3} ${C + 3} ${TOP} ${C + 3} water`);
    cmd(`fill ${C} ${FEET - 3} ${C} ${C} ${TOP - 2} ${C} water`);
  }
  if (lake) {
    cmd(`give ${name} stone_pickaxe 1`);
    cmd(`give ${name} cobblestone 16`);
    // Water 4 deep (FEET+4..+7) over all but a rim of stone, air over it.
    cmd(`fill ${C - R + 1} ${FEET + 4} ${C - R + 1} ${C + R - 1} ${FEET + 7} ${C + R - 1} water`);
    cmd(`fill ${C - R + 1} ${FEET + 8} ${C - R + 1} ${C + R - 1} ${FEET + 8} ${C + R - 1} air`);
  }
  if (portal) {
    // Obsidian 4 wide and 5 high across z = C+1, the inside (2 x 3) lit, its bottom row at FEET-1.
    cmd(`fill ${C - 2} ${FEET - 2} ${C + 1} ${C + 1} ${FEET + 2} ${C + 1} obsidian`);
    cmd(`fill ${C - 1} ${FEET - 1} ${C + 1} ${C} ${FEET + 1} ${C + 1} nether_portal[axis=x]`);
  }
  if (aquifer) {
    cmd(`give ${name} stone_pickaxe 1`);
    cmd(`give ${name} bucket 1`);
    cmd(`fill ${C + 3} ${FEET} ${C} ${C + 4} ${FEET + 1} ${C} water`);
  }
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  // up: the bot in the pocket down there, the place to go the pocket on top.
  const [SX, SY, SZ] = up ? [C + DOWN[0]!, FEET + DOWN[1]!, C + DOWN[2]!] : [C, FEET, C];
  const [GX, GY, GZ] = up ? [C, FEET, C] : [C + DOWN[0]!, FEET + DOWN[1]!, C + DOWN[2]!];
  cmd(`tp ${name} ${SX + 0.5} ${SY} ${SZ + 0.5}`);
  await Promise.race([moved, sleep(5000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  const budget = tower ? 45_000 : ore || aquifer || vein || lavafuel || down || lake || portal || cave ? 55_000 : 150_000;
  const held = (n: string) => bot.inventory.items().filter((i) => i.name === n).reduce((k, i) => k + i.count, 0);
  const rawIron = () => bot.inventory.items().filter((i) => i.name === 'raw_iron').reduce((n, i) => n + i.count, 0);
  const logsHeld = () => bot.inventory.items().filter((i) => i.name.endsWith('_log')).reduce((n, i) => n + i.count, 0);
  const ctx: SkillContext = { bot, mcData, signal: new AbortController().signal, deadline: Date.now() + budget + 5000, log: (...a: unknown[]) => log.info(`  ${a.map(String).join(' ')}`) };
  const t0 = Date.now();
  let result = 'got there';
  try {
    if (logs) result = await mineBlock(ctx, 'log', 2);
    else if (cave) {
      // Up to six calls of 55 s, as the agent calls again: by hand, stone takes 7.5 s a block.
      for (let call = 0; call < 6 && logsHeld() === 0 && !(cavex && bot.entity.position.y >= TOP + 0.5); call++) {
        const c = { ...ctx, deadline: Date.now() + budget + 5000 };
        const r = cavex ? explore(c, 'random', 32) : mineBlock(c, 'log', 2);
        result = `${call + 1} call(s): ${await r.catch((err: Error) => `threw: ${err.message}`)}`;
      }
    }
    else if (ore) result = await mineBlock(ctx, 'iron_ore', 1);
    else if (aquifer) result = await fillBucket(ctx, 'water');
    else if (vein) result = await mineBlock(ctx, 'iron', 2);
    else if (lake) result = await climbUp(ctx, FEET + 9);
    else if (portal) result = await enterPortal(ctx);
    else if (lavafuel) result = await smeltItem(ctx, 'raw_iron', 'auto', 1);
    else if (down) {
      // Up to three calls of 55 s, as the agent calls again ("call travelTo again").
      for (let call = 0; call < 3; call++) {
        const c = { ...ctx, deadline: Date.now() + budget + 5000 };
        result = `${call + 1} call(s): ${await travelTo(c, GX, GY, GZ)}`;
        if (/Arrived/.test(result)) break;
      }
    }
    else await gotoGoal(ctx, new goals.GoalBlock(C + 3, TOP + 1, C), budget);
  } catch (err) {
    result = `threw: ${(err as Error).message}`;
  }
  const p = bot.entity.position;
  // vein: all five, and not the one on its own.
  const otherLeft = bot.blockAt(new Vec3(C + OTHER[0]!, FEET + OTHER[1]!, C + OTHER[2]!))?.name === 'iron_ore';
  const there = bot.entity.position.distanceTo(new Vec3(GX + 0.5, GY, GZ + 0.5));
  const ok = portal ? /nether/.test(String(bot.game.dimension)) : lake ? p.y >= FEET + 7 && bot.health > 0 : down ? there <= 4 : cavex ? p.y >= TOP + 0.5 && bot.health > 0 && deaths === 0 : logs || cave ? logsHeld() > 0 : ore ? rawIron() > 0 : vein ? rawIron() === VEIN.length && otherLeft : lavafuel ? held('iron_ingot') === 1 && held('bucket') === 1 : aquifer ? held('water_bucket') > 0 : p.y >= TOP + 0.5;
  const left = bot.inventory.items().filter((i) => i.name === 'cobblestone').reduce((n, i) => n + i.count, 0);
  log.info(`${ok ? 'PASS' : 'FAIL'} pit-out ${values.mode}: ${result} | at ${p.floored()}, ${Math.round((Date.now() - t0) / 1000)} s${deaths ? `, ${deaths} death(s)` : ''}${tower ? `, ${left} cobblestone left` : ''}${logs || cave ? `, ${logsHeld()} log(s) held` : ''}${ore || vein ? `, ${rawIron()} raw iron` : ''}${vein ? `, the ore on its own ${otherLeft ? 'left' : 'mined'}` : ''}${aquifer ? `, ${held('water_bucket')} water bucket` : ''}${down ? `, ${there.toFixed(1)} blocks from the place` : ''}${lavafuel ? `, ${held('iron_ingot')} iron ingot, ${held('bucket')} empty bucket, ${held('lava_bucket')} lava bucket` : ''}`);
  // In two, under the 32768 blocks a fill may change.
  cmd(`fill ${C - R} ${BOTTOM} ${C - R} ${C + R} ${FEET} ${C + R} air`);
  cmd(`fill ${C - R} ${FEET + 1} ${C - R} ${C + R} ${TOP + 6} ${C + R} air`);
  if (PLAIN) cmd(`fill ${C - PLAIN} ${TOP} ${C - PLAIN} ${C + PLAIN} ${TOP} ${C + PLAIN} air`);
  cmd(`forceload remove ${C - FL} ${C - FL} ${C + FL} ${C + FL}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
