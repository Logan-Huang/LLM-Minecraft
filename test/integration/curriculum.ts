// The whole curriculum against a real server, from wood to the dead dragon, in a few minutes.
//
//   npm run test:curriculum -- [--server-cmd server/cmd.txt]
//
// Nobody could script the whole game, so a stand-in for the LLM sets up each stage with server
// commands (give, item replace, setblock, tp, kill) and checks, turn by turn, that the real agent
// loop reports the milestone it should: milestones that complete together, the ones a later one
// implies, and the ones that must not be skipped. Where the late-game skills matter, their real
// versions run: fillBucket fills a bucket from a water source, useItemOn lights a portal frame
// with flint and steel and puts the last eye of ender into an End portal frame, craftItem makes
// blaze powder and eyes of ender, sleepInBed sleeps at midnight, throwEnderEye throws an eye and the
// test compares its direction with the server's own /locate. The bot walks through a real nether
// portal (the world memory must save both ends) and a real End portal, and the dragon is killed
// with /kill: the exit portal and the egg must complete the last milestone.
//
// Builds a platform in the sky at x/z 6000, y 200. Mob spawning and the day/night cycle are off
// while it runs (back on at the end). It kills this world's Ender Dragon: use a test world.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { Bot } from 'mineflayer';
import { Vec3 } from 'vec3';
import { runAgent } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import type { LLMProvider, LLMRequest, LLMResponse } from '../../src/llm/types.js';
import { log } from '../../src/log/logger.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
const consoleLog = path.join(path.dirname(cmdFile), 'console.log');
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const CX = 6000;
const CZ = 6000;
const P = 200; // platform top; the bot stands at P + 1
// Nether portal frame along x at z = CZ + 8: obsidian from x CX+6..CX+9, y P+1..P+5.
const PORTAL = { x0: CX + 6, z: CZ + 8 };
// End portal room: a 3x3 opening at x CX-3..CX-1, z CZ+10..CZ+12, frames around it at y P+1.
const ROOM = { x0: CX - 3, z0: CZ + 10 };
const LAST_FRAME = { x: ROOM.x0 + 1, y: P + 1, z: ROOM.z0 - 1 }; // north side, middle: left empty

function portalRoom(): string[] {
  const out: string[] = [];
  const y = P + 1;
  for (let i = 0; i < 3; i++) {
    const x = ROOM.x0 + i;
    const z = ROOM.z0 + i;
    const eyeN = x === LAST_FRAME.x ? 'false' : 'true';
    out.push(`setblock ${x} ${y} ${ROOM.z0 - 1} end_portal_frame[facing=south,eye=${eyeN}]`);
    out.push(`setblock ${x} ${y} ${ROOM.z0 + 3} end_portal_frame[facing=north,eye=true]`);
    out.push(`setblock ${ROOM.x0 - 1} ${y} ${z} end_portal_frame[facing=east,eye=true]`);
    out.push(`setblock ${ROOM.x0 + 3} ${y} ${z} end_portal_frame[facing=west,eye=true]`);
  }
  return out;
}

interface Turn {
  prompt: string;
  /** The return value (or error) of the previous action, from the prompt. */
  last: string;
  bot: Bot;
}

interface Step {
  name: string;
  /** Milestone the prompt must show at the start of this turn. */
  expect: string;
  /** More checks of the prompt or the bot at the start of this turn; return a problem or nothing. */
  check?: (t: Turn) => string | undefined;
  /** Server commands to run before the code (the bot's name is filled in for N). */
  setup?: string[];
  settleMs?: number;
  /** The action's code (default: wait a moment). */
  code?: string;
}

let located: { x: number; z: number } | undefined;

const steps: Step[] = [
  { name: 'start', expect: 'wood', setup: ['give N stone_pickaxe'] },
  {
    name: 'stone pickaxe implies wood, table and wooden pickaxe',
    expect: 'stone_sword',
    setup: ['give N stone_sword', 'give N furnace', 'give N cooked_beef 3'],
  },
  {
    name: 'sword, furnace and food complete in a row',
    expect: 'torches',
    // The bed comes between the torches and the iron pickaxe: hand one over (its set-aside, with no
    // sheep about, is in the unit tests).
    setup: ['give N torch 8', 'give N white_bed', 'give N iron_pickaxe'],
  },
  {
    name: 'torches, bed and iron pickaxe',
    expect: 'iron_armor',
    setup: ['give N iron_chestplate', 'give N shield'],
  },
  {
    // The bot puts on armour it carries by itself (housekeeping), as a player does.
    name: 'chestplate and shield put on without being asked → fillBucket from a water source',
    expect: 'water_bucket',
    check: (t) => {
      const worn = `${t.bot.inventory.slots[6]?.name} / ${t.bot.inventory.slots[45]?.name}`;
      return worn === 'iron_chestplate / shield' ? undefined : `wearing ${worn}`;
    },
    setup: [`setblock ${CX + 3} ${P} ${CZ + 3} water`, 'give N bucket'],
    code: `return await fillBucket('water');`,
  },
  {
    name: 'water bucket filled',
    expect: 'diamond_pickaxe',
    check: (t) => (/filled a bucket with water/.test(t.last) ? undefined : `fillBucket: ${t.last}`),
    setup: ['give N diamond_pickaxe'],
  },
  {
    name: 'obsidian frame, lit with flint and steel (useItemOn)',
    expect: 'obsidian',
    setup: [
      `fill ${PORTAL.x0} ${P + 1} ${PORTAL.z} ${PORTAL.x0 + 3} ${P + 5} ${PORTAL.z} obsidian`,
      `fill ${PORTAL.x0 + 1} ${P + 2} ${PORTAL.z} ${PORTAL.x0 + 2} ${P + 4} ${PORTAL.z} air`,
      'give N flint_and_steel',
      // The bow and arrows come between the portal and the Nether (blazes): hand them over.
      'give N bow',
      'give N arrow 32',
    ],
    code: `return await useItemOn('flint_and_steel', {x: ${PORTAL.x0 + 1}, y: ${P + 1}, z: ${PORTAL.z}});`,
  },
  {
    name: 'portal lit (implies obsidian; no gold ore up here, so the gold helmet is put off; bow and arrows carried) → step into it',
    expect: 'enter_nether',
    check: (t) => (/above it nether_portal/.test(t.last) ? undefined : `useItemOn flint_and_steel: ${t.last}`),
    setup: [`tp N ${PORTAL.x0 + 1.5} ${P + 2} ${PORTAL.z + 0.5}`],
    code: `for (let i = 0; i < 30 && !String(bot.game.dimension).includes('nether'); i++) await sleep(500);\nawait sleep(2000);\nreturn bot.game.dimension;`,
  },
  {
    name: 'in the Nether; both portal ends remembered',
    expect: 'blaze_rods',
    check: (t) =>
      /- nether portal \(overworld\): \(600\d, 20\d, 600\d\)/.test(t.prompt) && /- nether portal \(the_nether\)/.test(t.prompt)
        ? undefined
        : `places: ${/# Places you know[\s\S]*?(?=\n\n#)/.exec(t.prompt)?.[0] ?? 'none'}`,
    setup: ['give N blaze_rod 7', 'give N ender_pearl 12'],
    code: `await craftItem('blaze_powder', 12);\nreturn await craftItem('ender_eye', 12);`,
  },
  {
    name: 'eyes crafted from rods and pearls → back to the Overworld, sleep at midnight',
    expect: 'stronghold',
    check: (t) => (t.bot.inventory.items().some((i) => i.name === 'ender_eye' && i.count >= 12) ? undefined : `eyes: ${t.last}`),
    setup: [`execute in minecraft:overworld run tp N ${CX + 0.5} ${P + 1} ${CZ - 5.5}`, 'time set midnight', 'give N red_bed'],
    settleMs: 4000,
    code: `return await sleepInBed();`,
  },
  {
    name: 'slept → throw an eye of ender',
    expect: 'stronghold',
    check: (t) => (/slept in the bed/.test(t.last) ? undefined : `sleepInBed: ${t.last}`),
    setup: ['time set day', `execute at N run locate structure minecraft:stronghold`],
    settleMs: 3000,
    code: `return await throwEnderEye();`,
  },
  {
    name: 'the eye flew towards the stronghold /locate finds → build the portal room',
    expect: 'stronghold',
    check: (t) => {
      const v = /"vector":\{"dx":(-?[\d.]+),"dz":(-?[\d.]+)\}/.exec(t.last);
      const from = /"from":"\((-?\d+), -?\d+, (-?\d+)\)"/.exec(t.last);
      if (!v || !from) return `throwEnderEye: ${t.last}`;
      if (!located) return 'no /locate result in the server console';
      const want = Math.atan2(located.z - Number(from[2]), located.x - Number(from[1]));
      const got = Math.atan2(Number(v[2]), Number(v[1]));
      const diff = Math.abs(((got - want + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) * (180 / Math.PI);
      return diff < 20 ? undefined : `eye went ${Math.round(diff)}° off the located stronghold ${JSON.stringify(located)}: ${t.last}`;
    },
    setup: portalRoom(),
  },
  {
    name: 'portal room found and remembered → put in the last eye (useItemOn)',
    expect: 'end_portal',
    check: (t) => (/- stronghold portal room: /.test(t.prompt) ? undefined : 'stronghold portal room not in "Places you know"'),
    code: `return await useItemOn('ender_eye', {x: ${LAST_FRAME.x}, y: ${LAST_FRAME.y}, z: ${LAST_FRAME.z}});`,
  },
  {
    name: 'portal open → jump in',
    expect: 'enter_end',
    check: (t) => (/frame has an eye: true/.test(t.last) ? undefined : `useItemOn ender_eye: ${t.last}`),
    setup: [`tp N ${ROOM.x0 + 1.5} ${P + 1.2} ${ROOM.z0 + 1.5}`],
    code: `for (let i = 0; i < 30 && !String(bot.game.dimension).includes('end'); i++) await sleep(500);\nawait sleep(2000);\nreturn bot.game.dimension;`,
  },
  {
    name: 'in the End → the dragon dies',
    expect: 'ender_dragon',
    setup: ['kill @e[type=minecraft:ender_dragon]'],
    settleMs: 2000,
    // The exit portal opens at the end of the dragon's death, about 10 s after the kill.
    code: `for (let i = 0; i < 40 && !findBlocks('end_portal', 160, 30).some((p) => Math.abs(p.x) <= 5 && Math.abs(p.z) <= 5); i++) await sleep(500);\nreturn 'waited';`,
  },
];

class StageProvider implements LLMProvider {
  readonly name = 'scripted';
  bot?: Bot;
  i = 0;
  results: Array<{ step: string; problem?: string }> = [];

  async complete(req: LLMRequest): Promise<LLMResponse> {
    const t0 = Date.now();
    const bot = this.bot!;
    const milestone = /\[milestone:([a-z0-9_]+)\]/.exec(req.prompt)?.[1] ?? '?';
    const turns = [...req.prompt.matchAll(/^Turn \d+ \[[^\]]*\] (.*)$/gm)];
    const failed = /LAST ACTION FAILED: ([^\n]*)/.exec(req.prompt)?.[1];
    const last = failed ?? turns.at(-1)?.[1] ?? '';
    const step = steps[this.i++];
    if (!step) return this.reply('done', `return 'all steps done';`, t0);
    const problems: string[] = [];
    if (milestone !== step.expect) problems.push(`milestone is ${milestone}, expected ${step.expect}`);
    const extra = step.check?.({ prompt: req.prompt, last, bot });
    if (extra) problems.push(extra);
    this.results.push({ step: step.name, problem: problems.join('; ') || undefined });
    log.info(`${problems.length ? 'FAIL' : 'ok  '} ${step.name}${problems.length ? `: ${problems.join('; ')}` : ''}`);
    for (const c of step.setup ?? []) cmd(c.replace(/\bN\b/g, bot.username));
    await sleep(step.settleMs ?? 1500);
    if (step.setup?.some((c) => c.includes('locate'))) located = readLocate();
    return this.reply(step.name, step.code ?? `await sleep(500);\nreturn 'ok';`, t0);
  }

  private reply(subgoal: string, code: string, t0: number): LLMResponse {
    return { text: JSON.stringify({ thought: 'test stage', subgoal: subgoal.slice(0, 60), code }), durationMs: Date.now() - t0, model: 'scripted' };
  }
}

let consoleStart = 0;
function readLocate(): { x: number; z: number } | undefined {
  const text = fs.readFileSync(consoleLog, 'utf8').slice(consoleStart);
  const m = [...text.matchAll(/nearest minecraft:stronghold is at \[(-?\d+), ~, (-?\d+)\]/g)].at(-1);
  return m ? { x: Number(m[1]), z: Number(m[2]) } : undefined;
}

const provider = new StageProvider();
const name = `Curr${Math.random().toString(16).slice(2, 7)}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-agent-curr-'));
const config = loadConfig(['--provider', 'scripted', '--fresh', '--max-turns', String(steps.length + 4)], {
  ...process.env,
  DATA_DIR: dataDir,
  SKILLS_DIR: path.join(dataDir, 'skills'),
  MC_USERNAME: name,
});

consoleStart = fs.existsSync(consoleLog) ? fs.statSync(consoleLog).size : 0;
let outcome = 'error';
let milestones = '';
try {
  const res = await runAgent(config, {
    provider,
    onSpawn: async (bot) => {
      provider.bot = bot;
      for (const r of ['spawn_mobs false', 'advance_time false', 'advance_weather false']) cmd(`gamerule ${r}`);
      cmd('time set day');
      cmd(`forceload add ${CX - 16} ${CZ - 16} ${CX + 16} ${CZ + 16}`);
      cmd(`fill ${CX - 12} ${P - 2} ${CZ - 12} ${CX + 12} ${P} ${CZ + 16} stone`);
      cmd(`fill ${CX - 12} ${P + 1} ${CZ - 12} ${CX + 12} ${P + 8} ${CZ + 16} air`);
      cmd(`kill @e[type=item,x=${CX},y=${P},z=${CZ},distance=..40]`);
      cmd(`clear ${bot.username}`);
      cmd(`tp ${bot.username} ${CX + 0.5} ${P + 1} ${CZ + 0.5}`);
      // Generating the platform's chunks can hold the teleport up for a while; the first milestone
      // check must not run at world spawn (where earlier tests left crafting tables).
      for (let i = 0; i < 300 && bot.entity.position.distanceTo(new Vec3(CX + 0.5, P + 1, CZ + 0.5)) > 3; i++) await sleep(100);
      if (bot.entity.position.distanceTo(new Vec3(CX + 0.5, P + 1, CZ + 0.5)) > 3) throw new Error('the bot never reached the test platform');
      await bot.waitForChunksToLoad();
      await sleep(1000);
    },
  });
  outcome = res.outcome.reason;
  milestones = `${res.progress.milestoneIndex}/${res.milestones}`;
  log.info(`Completed: ${res.progress.completed.map((c) => `${c.id}${c.implied ? '*' : ''}`).join(' ')}`);
  log.info(`Places: ${Object.keys(res.progress.places).join(', ')}; flags: ${JSON.stringify(res.progress.flags)}`);
} finally {
  for (const r of ['spawn_mobs true', 'advance_time true', 'advance_weather true']) cmd(`gamerule ${r}`);
}

const failed = provider.results.filter((r) => r.problem);
let missing = steps.length - provider.results.length;
// In a world whose dragon an earlier run killed, the exit portal is already open when the bot
// arrives, so the last milestone completes with enter_end and the last stage never gets a turn.
if (missing === 1 && outcome === 'complete' && provider.results.at(-1)?.step === steps.at(-2)!.name) {
  log.info('The dragon was already dead in this world (exit portal open on arrival): the last milestone completed on arrival.');
  missing = 0;
}
console.log(`\nRun outcome: ${outcome}, milestones ${milestones}.`);
console.table(provider.results.map((r) => ({ step: r.step, result: r.problem ?? 'ok' })));
const ok = outcome === 'complete' && failed.length === 0 && missing === 0;
console.log(ok ? `PASS: all ${steps.length} stages, curriculum complete.` : `FAIL: ${failed.length} stage(s) failed, ${missing} not reached, outcome ${outcome}.`);
process.exit(ok ? 0 : 1);
