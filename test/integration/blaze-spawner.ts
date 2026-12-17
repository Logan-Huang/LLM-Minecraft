// killBlazes at a blaze spawner against a real server, no LLM: how many rods a bot in iron gear with
// a sword, a shield and a bow gets per turn, and what it costs in health.
//
//   npm run test:blaze-spawner -- [--server-cmd server/cmd.txt] [--turns 10] [--case open|room|below|pillar|bridge|walled|walkin|ledge|perch|crowd] [--far] [--sword | --snowballs] [--leave N] [--blocks N] [--minutes N] [--room N] [--way-back N] [--food N]
//
// Builds, in the Nether at x/z 7000 (y 70), a nether-brick floor 31 x 31 with a spawner of blazes on
// a pedestal in the middle, as in a fortress, open to the sky (the Nether's) on every side. The bot
// starts 10 blocks from the spawner in iron armour with an iron sword, a shield, a bow and 64 arrows,
// and runs killBlazes(7) in turns of 55 s, the reflexes on (eat, flee, fight) as in a run, until it
// has 7 rods or the turns run out.
//
// The `room` case roofs the floor over 6 blocks up, as the spawner rooms of some fortresses are. The
// `below` case puts the floor on top of a netherrack cliff 12 blocks high and starts the bot at its
// foot, 21 blocks off, where it can't see the blazes (how a run's bot spent its turns: fighting
// blazes it could not see from 11 blocks under their spawner).
//
// The `pillar` case is recording 53's: the spawner on a pedestal room 7 x 7 over the lava sea, and
// the bot on top of its own netherrack pillar one wide, 4 blocks off diagonally at the spawner's
// level, risen 23 blocks from a bridge one wide; three blazes about, and no bow. It walls in there (a perch), and
// must get away out of the spawner's range without dying: passes when it ends 16 blocks or more
// from the spawner, alive. Recording 53's bot waited in those walls for 8 minutes while 4 blazes
// became 18.
//
// The `bridge` case is recording 73's: the spawner's room as in `pillar`, and the bot on a bridge one
// wide of its own 8 blocks under the spawner's level and 13 blocks from it, 10 blocks over a floor
// of warped nylium on netherrack; 24 netherrack, no bow, five blazes about. It walls in there (a
// perch) with about half its blocks, too few for a covered way out, and no rock round the walls to
// tunnel into. Passes when it ends 16 blocks or more from the spawner, alive. Recording 73's bot
// waited in those walls for over an hour at full health while 8 to 12 blazes came and went.
//
// The `ledge` case is recording 72's: the bot on a bedrock ledge 3 x 3, 6 blocks over the floor and 9
// blocks from the spawner, with no way down to a spot beside it (no bow, three blazes about). Its walk
// to camp there finds no path; recording 72's bot stood 10 s in the blazes' fire while the pathfinder
// thought, went from 20 health to 12, was sent on and back and was walled in by the reflexes at 9.
// Two blazes summoned and the spawner's first a minute on, wither skeletons killed as they come.
// Passes with no death and health never under 12 in its turns.
//
// The `perch` case is a stage bot's (bench job1147, run 3), at x/z -7000, far from any fortress, in a
// room of netherrack 49 x 49 and 30 high: the spawner on a floating platform of nether bricks 7 x 7,
// and the bot, with its bow, on a bridge one wide of its own 3 blocks over the platform and 10 blocks
// from the spawner, the bridge's end a step and a drop of 3 from the platform's edge, and the room's
// floor 4 blocks under the platform's top (a fall from the bridge is 7 blocks). Two blazes about, the spawner's one at a time every 20 to 30 s. That bot, at full health
// with a blaze 9 to 14 blocks off, was walled in on its perch over a 7 to 9 block drop each time it
// set off for the spawner or for the rods lying on the floor below, 6 turns in a row, and got none.
// Passes with 3 rods or more and no death.
//
// The `crowd` case is bench job1239's: at x/z -7000 too, a sealed room of netherrack 97 x 49 and 23
// high, the floor 31 x 31 and its spawner at the west end, eight blazes summoned round the spawner,
// and the bot just after it left them: the crowd marked as left (see noteCrowdLeft), the bot 45
// blocks east of the spawner behind a wall of netherrack across the room 30 blocks from it, out of
// their sight, as that bot was after it tunnelled 24 blocks off from 7 blazes round its hole. That
// bot, each call after, walked back over to the same floor ("not at the fortress yet"), saw them and
// left again, 6 calls in a row, none killed. Passes with no death and no walk back over to a floor
// within 40 blocks of the spawner within 5 minutes of the last leaving, 2 blazes or more still there.
//
// The `walkin` case is bench job1239's walk in beside a spawner it could not see: the `walled` room
// (walls 5 high round the spawner, fences on top), two blazes without AI in it round the cage (fewer
// than the four killBlazes falls back from), three with their AI beside the cage once the walk in
// starts, the spawner's first four 20 s after the bot comes, and the
// bot outside with its bow, one fight with a blaze out of sight and reach already counted, so the
// next sends it in beside the cage to wall in there (see blindFightsOf). That bot stood on its spot
// 2 blocks from the spawner for 3 s, the walk still going, while 5 blazes a block off took it from 20
// health to 10, and was at 2 in the hole it dug. Passes when the bot walled in by the spawner with
// no death and health never under 12 from the walk's start to the end of that turn.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { ControlLock } from '../../src/agent/control.js';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import type { DeathRecord } from '../../src/goals/progress.js';
import { log } from '../../src/log/logger.js';
import { Reflexes, type ReflexHost } from '../../src/reflex/index.js';
import { blindFightsOf, noteCrowdLeft } from '../../src/skills/nether.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';
import { Vec3 } from 'vec3';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    turns: { type: 'string', default: '10' },
    case: { type: 'string', default: 'open' },
    sword: { type: 'boolean', default: false },
    snowballs: { type: 'boolean', default: false },
    // From this turn on, travelTo a place 60 blocks off instead of killBlazes (as a run's bot is sent
    // back to its portal for food): it should leave the walls and the crowd under cover, never out
    // among them. Passes when it ends 16 or more blocks from the spawner, alive.
    leave: { type: 'string' },
    // N netherrack to build with instead of 64 cobblestone and 64 netherrack, and a lump of
    // netherrack 4 x 4 x 4 on a corner of the floor, 12 to 15 blocks from the spawner, to get more
    // from, as the rock round a fortress is.
    blocks: { type: 'string' },
    // End the run this many minutes in, stopping the turn under way, and print the result line
    // (a timeout from outside ends it with none).
    minutes: { type: 'string' },
    // The walkin case: this many blazes without AI in the room round the cage instead of two (at
    // most 6). Four or more are a crowd: it passes then with no death and no walk in beside the cage
    // with four or more blazes within 20 blocks of the bot.
    room: { type: 'string' },
    // The food points the way back to the portal takes (as Agent.shortOfFoodForTheWay counts them,
    // the bot far from its portal): with less carried, the reflexes are told so, and the next turn
    // goes 60 blocks off instead of killBlazes, as the planner sends a bot back for food. Passes with
    // no death, 16 or more blocks from the spawner at the end, having set off with half the way's
    // food or more. Recording 88's bot, 600 blocks from its portal, camped by a spawner and ate all it
    // had there before it was let go.
    'way-back': { type: 'string' },
    // N cooked beef in the kit instead of 24.
    food: { type: 'string' },
    // The crowd case: the room on east to 120 blocks from the spawner, and a second spawner on a floor
    // of its own 100 blocks east of the first, 55 from the bot. Passes with no death, no walk for the
    // far spawner, and the bot back within 16 blocks of the first spawner (the crowd gone) before the
    // end (--minutes).
    far: { type: 'boolean', default: false },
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
// Centre, floor top, half-width of the floor. The `perch` case's arena far from x/z 7000, whose
// fortress (its spawner 70 blocks off) sent its own blazes over and spawned more in the arena (8 or 9
// in view where its spawner keeps 2), and whose lava ran in at the open sides: at -7000 the nearest
// fortress is 995 blocks off.
const C = values.case === 'perch' || values.case === 'crowd' ? -7000 : 7000, F = 70, R = 15;
const TURNS = Math.max(1, Number(values.turns) || 10);
const ROOM = values.case === 'room';
const BELOW = values.case === 'below';
const PILLAR = values.case === 'pillar';
const BRIDGE = values.case === 'bridge';
const LEDGE = values.case === 'ledge';
const PERCH = values.case === 'perch';
const CROWD = values.case === 'crowd';
const FAR = CROWD && values.far === true;
// The crowd case's east end of the room, and (--far) its second spawner's x.
const EAST = FAR ? 120 : 72;
const FAR_X = C + 100;
const WALKIN = values.case === 'walkin';
const ROOM_N = Math.max(1, Math.min(6, Number(values.room ?? 2)));
// walled: the spawner's room walled round 5 high with fences on top and no door, the bot outside it
// with a bow. Recording 69's bot stood so 6 blocks from a spawner for 10 minutes, the blazes inside.
const WALLED = values.case === 'walled' || values.case === 'roofed' || values.case === 'walkin';
// Roofed: the walls a fortress's spawner room has, roof and all, fence windows in them; the blazes
// stay inside, seen through the fences and out of reach (recording 69: 10 minutes of holds outside).
const ROOFED = values.case === 'roofed';
// --sword: no bow or arrows, as a run's bot comes to a fortress when it found no string for one.
const SWORD = Boolean(values.sword);
// --snowballs: no bow, 32 snowballs instead, as recording 67's bot came to its fortress.
const SNOW = Boolean(values.snowballs);
const BLOCKS = values.blocks === undefined ? undefined : Math.max(0, Number(values.blocks) || 0);
const MINUTES = values.minutes ? Math.max(1, Number(values.minutes) || 1) : 0;
const WAY_BACK = values['way-back'] ? Math.max(1, Number(values['way-back']) || 1) : 0;
const FOOD = values.food === undefined ? 24 : Math.max(0, Number(values.food) || 0);

function build(): void {
  inNether(`forceload add ${C - 32} ${C - 32} ${C + 32} ${C + 32}`);
  if (CROWD) {
    // Air over a netherrack ground from 24 west of the spawner to 72 east of it and 24 either side,
    // walled and roofed; the fortress floor at the west end, level with the ground.
    inNether(`forceload add ${C - 32} ${C - 32} ${C + EAST + 8} ${C + 32}`);
    for (let y = F - 6; y <= F + 17; y += 4) inNether(`fill ${C - 25} ${y} ${C - 25} ${C + EAST + 1} ${Math.min(y + 3, F + 17)} ${C + 25} netherrack`);
    for (let y = F + 1; y <= F + 16; y += 4) inNether(`fill ${C - 24} ${y} ${C - 24} ${C + EAST} ${Math.min(y + 3, F + 16)} ${C + 24} air`);
    if (FAR) {
      inNether(`fill ${FAR_X - R} ${F - 1} ${C - R} ${FAR_X + R} ${F} ${C + R} nether_bricks`);
      inNether(`fill ${FAR_X - 1} ${F + 1} ${C - 1} ${FAR_X + 1} ${F + 1} ${C + 1} nether_bricks`);
      inNether(`setblock ${FAR_X} ${F + 2} ${C} spawner{SpawnData:{entity:{id:"minecraft:blaze"}}}`);
    }
    inNether(`fill ${C - R} ${F - 1} ${C - R} ${C + R} ${F} ${C + R} nether_bricks`);
    inNether(`fill ${C - 1} ${F + 1} ${C - 1} ${C + 1} ${F + 1} ${C + 1} nether_bricks`);
    inNether(`setblock ${C} ${F + 2} ${C} spawner{SpawnData:{entity:{id:"minecraft:blaze"}}}`);
    // The wall across the room between the bot and the spawner, 30 and 31 blocks east of it.
    inNether(`fill ${C + 30} ${F + 1} ${C - 24} ${C + 31} ${F + 16} ${C + 24} netherrack`);
    inNether(`kill @e[type=!player,x=${C},y=${F},z=${C},distance=..${FAR ? 130 : 80}]`);
    return;
  }
  if (BRIDGE) {
    // Air from the floor up to the roof, the floor (netherrack under a top of nylium), the room and
    // the bot's bridge, from its spot 10 blocks west of the spawner and 3 north, on 9 blocks north.
    for (let y = F - 16; y <= F + 26; y += 4) inNether(`fill ${C - 24} ${y} ${C - 24} ${C + 24} ${Math.min(y + 3, F + 26)} ${C + 24} air`);
    inNether(`fill ${C - 24} ${F - 26} ${C - 24} ${C + 24} ${F - 18} ${C + 24} netherrack`);
    inNether(`fill ${C - 24} ${F - 17} ${C - 24} ${C + 24} ${F - 17} ${C + 24} warped_nylium`);
    inNether(`fill ${C - 24} ${F + 27} ${C - 24} ${C + 24} ${F + 27} ${C + 24} netherrack`);
    inNether(`fill ${C - 3} ${F - 1} ${C - 3} ${C + 3} ${F} ${C + 3} nether_bricks`);
    inNether(`fill ${C - 3} ${F + 1} ${C - 3} ${C + 3} ${F + 1} ${C + 3} nether_brick_fence hollow`);
    inNether(`fill ${C - 1} ${F + 1} ${C - 1} ${C + 1} ${F + 1} ${C + 1} nether_bricks`);
    inNether(`setblock ${C} ${F + 2} ${C} spawner{SpawnData:{entity:{id:"minecraft:blaze"}}}`);
    inNether(`fill ${C - 10} ${F - 7} ${C - 12} ${C - 10} ${F - 7} ${C - 3} netherrack`);
    inNether(`kill @e[type=!player,x=${C},y=${F},z=${C},distance=..48]`);
    return;
  }
  if (PERCH) {
    // Air from the floor below up to the roof, the platform with the spawner, and the bot's bridge
    // one wide from 4 blocks west of the spawner on 14 blocks west, 3 blocks over the platform.
    // Walled round, floored and roofed with netherrack: no lava or mobs in from outside.
    for (let y = F - 3; y <= F + 26; y += 4) inNether(`fill ${C - 24} ${y} ${C - 24} ${C + 24} ${Math.min(y + 3, F + 26)} ${C + 24} air`);
    inNether(`fill ${C - 24} ${F - 9} ${C - 24} ${C + 24} ${F - 4} ${C + 24} netherrack`);
    inNether(`fill ${C - 24} ${F + 27} ${C - 24} ${C + 24} ${F + 27} ${C + 24} netherrack`);
    for (const [x1, z1, x2, z2] of [[C - 25, C - 25, C + 25, C - 25], [C - 25, C + 25, C + 25, C + 25], [C - 25, C - 25, C - 25, C + 25], [C + 25, C - 25, C + 25, C + 25]])
      inNether(`fill ${x1} ${F - 9} ${z1} ${x2} ${F + 27} ${z2} netherrack`);
    inNether(`fill ${C - 3} ${F - 1} ${C - 3} ${C + 3} ${F} ${C + 3} nether_bricks`);
    inNether(`fill ${C - 1} ${F + 1} ${C - 1} ${C + 1} ${F + 1} ${C + 1} nether_bricks`);
    // One blaze at a time, every 20 to 30 s: a fortress's walls keep most of a real spawner's blazes
    // out of sight, and the stage bot had one or two in view (in the open, this spawner had 6 out
    // in the first seconds, and the hide walled the bot in for them at once, perch or not).
    inNether(`setblock ${C} ${F + 2} ${C} spawner{SpawnData:{entity:{id:"minecraft:blaze"}},SpawnCount:1,MaxNearbyEntities:2,MinSpawnDelay:400,MaxSpawnDelay:600,Delay:400}`);
    inNether(`fill ${C - 18} ${F + 3} ${C} ${C - 4} ${F + 3} ${C} netherrack`);
    inNether(`kill @e[type=!player,x=${C},y=${F},z=${C},distance=..48]`);
    return;
  }
  if (PILLAR) {
    // Air from the lava sea 30 down up to the roof, the room, the pillar and the bridge it rose from.
    for (let y = F - 29; y <= F + 26; y += 4) inNether(`fill ${C - 24} ${y} ${C - 24} ${C + 24} ${Math.min(y + 3, F + 26)} ${C + 24} air`);
    inNether(`fill ${C - 24} ${F - 30} ${C - 24} ${C + 24} ${F - 30} ${C + 24} lava`);
    inNether(`fill ${C - 24} ${F + 27} ${C - 24} ${C + 24} ${F + 27} ${C + 24} netherrack`);
    inNether(`fill ${C - 3} ${F - 1} ${C - 3} ${C + 3} ${F} ${C + 3} nether_bricks`);
    inNether(`fill ${C - 3} ${F + 1} ${C - 3} ${C + 3} ${F + 1} ${C + 3} nether_brick_fence hollow`);
    inNether(`fill ${C - 1} ${F + 1} ${C - 1} ${C + 1} ${F + 1} ${C + 1} nether_bricks`);
    inNether(`setblock ${C} ${F + 2} ${C} spawner{SpawnData:{entity:{id:"minecraft:blaze"}}}`);
    inNether(`fill ${C - 4} ${F - 22} ${C - 4} ${C - 4} ${F + 1} ${C - 4} netherrack`);
    inNether(`fill ${C - 24} ${F - 23} ${C - 4} ${C - 4} ${F - 23} ${C - 4} netherrack`);
    inNether(`kill @e[type=!player,x=${C},y=${F},z=${C},distance=..48]`);
    return;
  }
  // Clear a box of air around it (lava sea and netherrack alike), in slices under the fill limit.
  for (let y = F - 14; y <= F + 26; y += 4) inNether(`fill ${C - 24} ${y} ${C - 24} ${C + 24} ${Math.min(y + 3, F + 26)} ${C + 24} air`);
  // A ceiling over it all: a lavafall from the Nether's roof spread over the floor once.
  inNether(`fill ${C - 24} ${F + 27} ${C - 24} ${C + 24} ${F + 27} ${C + 24} netherrack`);
  inNether(`fill ${C - R} ${F - 1} ${C - R} ${C + R} ${F} ${C + R} nether_bricks`);
  // The spawner on a 3 x 3 pedestal a block up, as in a fortress.
  inNether(`fill ${C - 1} ${F + 1} ${C - 1} ${C + 1} ${F + 1} ${C + 1} nether_bricks`);
  // On the ledge, the spawner's first blazes a minute on: two summoned ones to start with, so the walls
  // the reflexes put up are not left at once from a crowd (see killBlazes). For walkin, 20 s on: about
  // when its fight with a blaze out of sight ends and it sets off for the cage, as job1239's bot did
  // (the spawner's four at once at the start had the bot leave 8 blazes at its first turn).
  // With --room 4 or more, 2 minutes on: the crowd round the cage is the room's own blazes, the same
  // each run, when the bot comes to choose (the spawner's first ones had it leave from seven instead).
  inNether(`setblock ${C} ${F + 2} ${C} spawner{${LEDGE ? 'Delay:1200,' : WALKIN && ROOM_N >= 4 ? 'Delay:2400,' : WALKIN ? 'Delay:400,' : ''}SpawnData:{entity:{id:"minecraft:blaze"}}}`);
  if (ROOM) {
    inNether(`fill ${C - R} ${F + 7} ${C - R} ${C + R} ${F + 7} ${C + R} nether_bricks`);
  }
  if (WALLED) {
    for (const [x1, z1, x2, z2] of [[C - 5, C - 5, C + 5, C - 5], [C - 5, C + 5, C + 5, C + 5], [C - 5, C - 5, C - 5, C + 5], [C + 5, C - 5, C + 5, C + 5]]) {
      inNether(`fill ${x1} ${F + 1} ${z1} ${x2} ${F + 4} ${z2} nether_bricks`);
      inNether(`fill ${x1} ${F + 5} ${z1} ${x2} ${F + 5} ${z2} ${ROOFED ? 'nether_bricks' : 'nether_brick_fence'}`);
      if (ROOFED) inNether(`fill ${x1} ${F + 3} ${z1} ${x2} ${F + 4} ${z2} nether_brick_fence`);
    }
    if (ROOFED) {
      for (const [x, z] of [[C - 5, C - 5], [C - 5, C + 5], [C + 5, C - 5], [C + 5, C + 5]]) inNether(`fill ${x} ${F + 3} ${z} ${x} ${F + 4} ${z} nether_bricks`);
      inNether(`fill ${C - 5} ${F + 6} ${C - 5} ${C + 5} ${F + 6} ${C + 5} nether_bricks`);
    }
  }
  if (BELOW) {
    inNether(`fill ${C - 24} ${F - 14} ${C - 24} ${C + 24} ${F - 12} ${C + 24} netherrack`);
    inNether(`fill ${C - R} ${F - 11} ${C - R} ${C + R} ${F - 2} ${C + R} netherrack`);
  }
  if (BLOCKS !== undefined) inNether(`fill ${C + 12} ${F + 1} ${C - 15} ${C + 15} ${F + 4} ${C - 12} netherrack`);
  if (LEDGE) inNether(`fill ${C + 8} ${F + 1} ${C - 1} ${C + 10} ${F + 6} ${C + 1} bedrock`);
  inNether(`kill @e[type=!player,x=${C},y=${F},z=${C},distance=..48]`);
}

class Host implements ReflexHost {
  readonly control = new ControlLock();
  acting = false;
  notes: string[] = [];
  interrupts: string[] = [];
  deaths: DeathRecord[] = [];
  abort?: AbortController;
  isActing() {
    return this.acting;
  }
  isPaused() {
    return false;
  }
  interruptAction(reason: string) {
    if (!this.acting) return;
    this.interrupts.push(reason);
    this.abort?.abort(new Error(reason));
  }
  note(text: string) {
    this.notes.push(text);
    log.info(`note → ${text}`);
  }
  turnNumber() {
    return 0;
  }
  recordDeath(d: DeathRecord) {
    this.deaths.push(d);
  }
  /** See --way-back. */
  short?: () => boolean;
  shortOfFoodForTheWay() {
    return this.short?.() ?? false;
  }
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Blaze${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  if (PERCH || CROWD) {
    // Its chunks never made before: made and loaded before the fills.
    inNether(`forceload add ${C - 32} ${C - 32} ${C + 32} ${C + 32}`);
    await sleep(15000);
  }
  build();
  await sleep(1500);
  cmd(`clear ${name}`);
  // No bow on the pillar: shot from the walls there, the rods fall into the drop (recording 53's
  // bot shot 5 blazes so and had none), and the crowd grows as it did there.
  for (const item of [
    'iron_sword', 'shield', ...(PILLAR || BRIDGE || LEDGE || SWORD || SNOW ? [] : ['bow', 'arrow 64']), ...(SNOW ? ['snowball 32'] : []), 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots',
    `cooked_beef ${FOOD}`, ...(BRIDGE ? ['netherrack 24'] : BLOCKS === undefined ? ['cobblestone 64', 'netherrack 64'] : BLOCKS ? [`netherrack ${BLOCKS}`] : []), 'iron_pickaxe',
  ]) cmd(`give ${name} ${item}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  inNether(BELOW ? `tp ${name} ${C + 21.5} ${F - 11} ${C + 0.5}` : PERCH ? `tp ${name} ${C - 9.5} ${F + 4} ${C + 0.5}` : BRIDGE ? `tp ${name} ${C - 9.5} ${F - 6} ${C - 2.5}` : PILLAR ? `tp ${name} ${C - 3.5} ${F + 2} ${C - 3.5}` : LEDGE ? `tp ${name} ${C + 9.5} ${F + 7} ${C + 0.5}` : CROWD ? `tp ${name} ${C + 45.5} ${F + 1} ${C + 0.5}` : `tp ${name} ${C + 10.5} ${F + 1} ${C + 0.5}`);
  await Promise.race([moved, sleep(8000)]);
  await bot.waitForChunksToLoad();
  cmd(`effect give ${name} instant_health 1 10`);
  cmd(`effect give ${name} saturation 1 10`);
  await sleep(2500);
  for (const piece of ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'] as const) {
    const it = bot.inventory.items().find((i) => i.name === piece);
    if (it) await bot.equip(it, piece === 'iron_helmet' ? 'head' : piece === 'iron_chestplate' ? 'torso' : piece === 'iron_leggings' ? 'legs' : 'feet').catch(() => {});
  }
  const shield = bot.inventory.items().find((i) => i.name === 'shield');
  if (shield) await bot.equip(shield, 'off-hand').catch(() => {});

  const host = new Host();
  // The kit's only food: 8 points a piece.
  const foodPoints = () => countItem(bot, 'cooked_beef') * 8;
  if (WAY_BACK) host.short = () => foodPoints() < WAY_BACK;
  const reflexes = new Reflexes(bot, mcData, host);
  reflexes.start();
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
  });
  if (PERCH) {
    // Two over the platform, in sight of the bot: the hide walls in on the perch.
    for (const [dx, dy, dz] of [[2, 3, 2], [-1, 4, -3]]) inNether(`summon blaze ${C + dx} ${F + dy} ${C + dz}`);
    await sleep(4000);
  }
  if (PILLAR || LEDGE) {
    // Three blazes about the room, as when the bot came up: the hide walls in on the perch.
    for (const [dx, dy, dz] of [[2, 4, 3], [-2, 5, 4], [4, 3, -2]].slice(0, LEDGE ? 2 : 3)) inNether(`summon blaze ${C + dx} ${F + dy} ${C + dz}`);
    await sleep(PILLAR ? 4000 : 1000);
  }
  if (CROWD) {
    // Eight round the spawner, more than killBlazes takes on at once, left just now.
    for (const [dx, dy, dz] of [[2, 3, 2], [-2, 4, 3], [3, 3, -2], [-3, 5, -3], [1, 6, -4], [-4, 3, 1], [4, 5, 4], [0, 4, 5]]) inNether(`summon blaze ${C + dx} ${F + dy} ${C + dz}`);
    await sleep(3000);
    noteCrowdLeft(bot, new Vec3(C, F + 2, C));
  }
  if (WALKIN) {
    // Two in the room round the cage, out of the bot's sight; one blind fight counted already. Five
    // had it fall back from them ("5 blazes within 20 blocks"), as four or more do; two with their
    // AI flew up out of the room and were shot. Without AI they stay, out of sight and reach. Three
    // more with their AI come beside the cage once the walk in starts (see watchLog).
    // With --room, more: recording 85's bot walked in beside a cage among 6 and burned to death.
    for (const [dx, dy, dz] of [[2, 1, 2], [-2, 2, -2], [2, 2, -3], [-3, 1, 2], [0, 3, 3], [3, 2, 0]].slice(0, ROOM_N)) inNether(`summon blaze ${C + dx} ${F + dy} ${C + dz} {NoAI:1b}`);
    await sleep(3000);
    blindFightsOf(bot).push(Date.now());
  }
  if (BRIDGE) {
    // Five between the room and the bridge, in sight of the bot: the hide walls in on the perch.
    for (const [dx, dy, dz] of [[-4, 1, -1], [-6, -2, 2], [-3, 3, -4], [-7, 0, -6], [-2, -3, 3]]) inNether(`summon blaze ${C + dx} ${F + dy} ${C + dz}`);
    await sleep(5000);
  }
  // No wither skeletons in the ledge's fight (the arena can stand in a fortress's bounds): they would
  // count with the blazes and the bot leave them all (see netherCrowd), not walk to camp.
  const noSkeletons = LEDGE ? setInterval(() => inNether(`kill @e[type=wither_skeleton,x=${C},y=${F},z=${C},distance=..48]`), 2000) : undefined;
  const blazeCount = () => Object.values(bot.entities).filter((e) => e.name === 'blaze').length;
  const spawnerAt = () => bot.entity.position.distanceTo({ x: C + 0.5, y: F + 2.5, z: C + 0.5 } as never);
  const kill = new SkillRegistry().get('killBlazes')!;
  const travel = new SkillRegistry().get('travelTo')!;
  const LEAVE = values.leave ? Math.max(1, Number(values.leave) || 1) : 0;
  const t0 = Date.now();
  let lowest = bot.health;
  const healthWatch = setInterval(() => {
    if (bot.health > 0) lowest = Math.min(lowest, bot.health);
  }, 250);
  let timeUp = false;
  // A wait for calm in camp walls can run its full 8 minutes: the end of the test's time ends it too.
  let endWait: () => void = () => {};
  const timeUpWait = new Promise<void>((resolve) => (endWait = resolve));
  const timer = MINUTES
    ? setTimeout(() => {
        timeUp = true;
        host.abort?.abort(new Error(`the test's ${MINUTES} minutes are up`));
        endWait();
      }, MINUTES * 60_000)
    : undefined;
  const turns: string[] = [];
  // --way-back: when the food carried first fell short of the way, and when and with what it set off back.
  let shortAt: number | undefined;
  let backAt: number | undefined;
  let backFood: number | undefined;
  const shortWatch = setInterval(() => {
    if (WAY_BACK && shortAt === undefined && bot.health > 0 && foodPoints() < WAY_BACK) shortAt = Date.now();
  }, 250);
  // The crowd case: when it left a crowd (marked so at the start), and its walks back over to the
  // spawner's floor within 5 minutes of that with 2 blazes or more still within 32 blocks of it.
  const leftAt: number[] = CROWD ? [Date.now()] : [];
  let walksBack = 0;
  // --far: walks set off for the far spawner, and when the bot was first back within 16 blocks of the first.
  let farWalks = 0;
  let homeAt: number | undefined;
  const homeWatch = setInterval(() => {
    if (FAR && homeAt === undefined && bot.health > 0 && spawnerAt() < 16) homeAt = Date.now();
  }, 250);
  // The walkin case: lowest health from the walk in beside the cage to the end of that turn.
  let walkFrom: number | undefined;
  let walkLow = Infinity;
  let walkWalled = false;
  // Blazes within 20 blocks of the bot as it set off in beside the cage.
  let walkCrowd = 0;
  const walkWatch = setInterval(() => {
    if (walkFrom !== undefined && bot.health > 0) walkLow = Math.min(walkLow, bot.health);
  }, 100);
  const watchLog = (text: string) => {
    if (/out of sight: in beside it/.test(text) && walkFrom === undefined) {
      walkFrom = Date.now();
      walkCrowd = Object.values(bot.entities).filter((e) => e.name === 'blaze' && e.position.distanceTo(bot.entity.position) < 20).length;
      // Three with their AI beside the cage as the walk in starts, on the bot's way: job1239's bot
      // walked into five a block off (20 to 10 health in 3 s, 2 by the time it was in its hole).
      for (const [dx, dy, dz] of [[2, 1, 0], [1, 2, -2], [-1, 1, 2]]) inNether(`summon blaze ${C + dx} ${F + dy} ${C + dz}`);
    }
    if (/blazes within 20 blocks: leaving|Tunnelled \d+ blocks off through the rock from [^.]*blaze|Boxed a way out \d+ steps from [^.]*blaze/.test(text)) leftAt.push(Date.now());
    const to = /^to the spawner at \((-?\d+), (-?\d+), (-?\d+)\)/.exec(text);
    if (FAR && to && Number(to[1]) === FAR_X) farWalks++;
    const m = /not at the fortress yet: over to its nearest floor.* at \((-?\d+), (-?\d+), (-?\d+)\)/.exec(text);
    if (m && Math.hypot(Number(m[1]) - C, Number(m[3]) - C) < 40) {
      const last = leftAt.at(-1);
      const crowd = Object.values(bot.entities).filter((e) => e.name === 'blaze' && Math.hypot(e.position.x - C, e.position.z - C) < 32).length;
      if (last !== undefined && Date.now() - last < 5 * 60_000 && crowd >= 2) walksBack++;
    }
  };
  for (let turn = 1; turn <= TURNS; turn++) {
    if ((!LEAVE && !WAY_BACK && countItem(bot, 'blaze_rod') >= 7) || deaths || timeUp) break;
    if (backAt !== undefined && spawnerAt() >= 24) break;
    if (LEAVE && turn > LEAVE && spawnerAt() >= 24) break;
    if (BRIDGE && turn > 1 && spawnerAt() >= 24) break;
    // As the agent does before each turn: let the reflexes finish (a hide waits for its shelter).
    await Promise.race([reflexes.waitForCalm(30_000), timeUpWait]);
    if (timeUp) break;
    const release = await host.control.acquire('action');
    host.acting = true;
    host.abort = new AbortController();
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: host.abort.signal,
      deadline: Date.now() + 55_000,
      log: (...args: unknown[]) => {
        const text = args.map(String).join(' ');
        watchLog(text);
        log.info(`  ${text}`);
      },
    };
    const before = countItem(bot, 'blaze_rod');
    if (WAY_BACK && backAt === undefined && foodPoints() < WAY_BACK) {
      backAt = Date.now();
      backFood = foodPoints();
      log.info(`back for food: ${backFood} food points, short of the way's ${WAY_BACK}${shortAt === undefined ? '' : ` for ${Math.round((backAt - shortAt) / 1000)} s`}`);
    }
    let result: string;
    try {
      result = String((LEAVE && turn >= LEAVE) || backAt !== undefined ? await travel.run(ctx, C + 60, F + 1, C) : await kill.run(ctx, Math.max(1, 7 - before)));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    } finally {
      host.acting = false;
      release();
    }
    const line = `turn ${turn} (${Math.round((Date.now() - t0) / 1000)} s): +${countItem(bot, 'blaze_rod') - before} rods (have ${countItem(bot, 'blaze_rod')}), health ${bot.health.toFixed(1)}, ${blazeCount()} blazes, ${spawnerAt().toFixed(1)} from the spawner at ${bot.entity.position.floored()} | ${result.slice(0, 260)}`;
    turns.push(line);
    log.info(line);
    if (timeUp) break;
    if (WALKIN && walkFrom !== undefined) {
      walkWalled = /walled in (?:at|where it stood)/.test(result);
      break;
    }
    // Let a reflex that took over finish, as the agent's next turn would wait for it.
    await sleep(1500);
  }
  clearTimeout(timer);
  clearInterval(healthWatch);
  clearInterval(walkWatch);
  clearInterval(shortWatch);
  clearInterval(homeWatch);
  clearInterval(noSkeletons);
  reflexes.stop();
  const rods = countItem(bot, 'blaze_rod');
  const secs = Math.round((Date.now() - t0) / 1000);
  const away = spawnerAt();
  const ok = WALKIN && ROOM_N >= 4 ? deaths === 0 && (walkFrom === undefined || walkCrowd < 4) : WALKIN ? deaths === 0 && walkWalled && walkLow >= 12 : FAR ? deaths === 0 && farWalks === 0 && homeAt !== undefined : CROWD ? deaths === 0 && walksBack === 0 : LEDGE ? deaths === 0 && lowest >= 12 : PERCH ? deaths === 0 && rods >= 3 : PILLAR || BRIDGE || LEAVE ? deaths === 0 && away >= 16 : WAY_BACK ? deaths === 0 && away >= 16 && backFood !== undefined && backFood >= WAY_BACK / 2 : rods >= 7 && deaths === 0;
  log.info(`${ok ? 'PASS' : 'FAIL'} blaze-spawner ${values.case}${SWORD ? ' (sword only)' : SNOW ? ' (snowballs, no bow)' : ''}${LEAVE ? `, leaving from turn ${LEAVE}` : ''}${WAY_BACK ? `, ${FOOD} cooked beef, the way back ${WAY_BACK} food points` : ''}${BLOCKS !== undefined ? `, ${BLOCKS} blocks` : ''}: ${rods} rods in ${turns.length} turns (${secs} s${timeUp ? `, stopped at ${MINUTES} minutes` : ''}), lowest health ${lowest.toFixed(1)}, deaths ${deaths}, interrupts ${host.interrupts.length}, ${away.toFixed(1)} from the spawner, ${blazeCount()} blazes in view, ${countItem(bot, 'netherrack') + countItem(bot, 'cobblestone')} blocks left${WALKIN ? `; ${ROOM_N} blazes without AI in the room; ${walkFrom === undefined ? 'never walked in beside the cage' : `walked in beside the cage ${Math.round((walkFrom - t0) / 1000)} s in with ${walkCrowd} blazes within 20 blocks, ${walkWalled ? 'walled in by it' : 'no walls by it'}, lowest health from then to the turn's end ${walkLow.toFixed(1)}`}` : ''}${WAY_BACK ? `; ${backAt === undefined ? `never set off back (food short ${shortAt === undefined ? 'never' : `from ${Math.round((shortAt - t0) / 1000)} s`}, ${foodPoints()} points left)` : `set off back ${Math.round((backAt - t0) / 1000)} s in with ${backFood} food points${shortAt === undefined ? '' : `, ${Math.round((backAt - shortAt) / 1000)} s after its food fell short`}`}` : ''}${CROWD ? `; left a crowd ${leftAt.length} times (with the start), walked back over to the spawner's floor ${walksBack} times within 5 minutes of that with the crowd there` : ''}${FAR ? `; set off for the far spawner ${farWalks} times; ${homeAt === undefined ? 'never back within 16 blocks of the first spawner' : `back within 16 blocks of the first spawner ${Math.round((homeAt - t0) / 1000)} s in`}` : ''}`);
  for (const n of host.interrupts) log.info(`  interrupt: ${n}`);
  inNether(`kill @e[type=!player,x=${C},y=${F},z=${C},distance=..48]`);
  inNether(`forceload remove ${C - 32} ${C - 32} ${C + 32} ${C + 32}`);
  if (FAR) inNether(`kill @e[type=!player,x=${FAR_X},y=${F},z=${C},distance=..48]`);
  if (CROWD) inNether(`forceload remove ${C - 32} ${C - 32} ${C + EAST + 8} ${C + 32}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
