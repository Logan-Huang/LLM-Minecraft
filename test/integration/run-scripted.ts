// End-to-end smoke test against a real server, with no LLM: the ScriptedProvider plays the
// phase-1 curriculum (logs → crafting table → wooden pickaxe → stone pickaxe) through the same
// loop, sandbox and skills the LLM uses. Each run uses a brand-new player (empty inventory) and a
// fresh data dir.
//
//   npm run test:integration -- [--runs 3] [--spread 1500] [--max-turns 30] [--until stone_pickaxe] [--viewer]
//
// --until sets the last milestone of the run (default stone_pickaxe).
//
// --tp "x y z" starts every run at that spot instead (to replay a hard start); with --nether, that
// spot in the Nether (to start two versions of the code at the same spot).
// --from <milestone> starts at a later milestone (the earlier ones count as done), and
// --give "iron_pickaxe, torch 32, cooked_beef 16" hands the bot items first: to test one late
// milestone without playing up to it.
// --day sets the time to morning before each run, like the start of a new world.
// --spread N teleports each bot to a random surface spot within N blocks of 0,0 by writing a
// /spreadplayers command into the server's console pipe (--server-cmd, default server/cmd.txt,
// as created by the start command in the README). Without it, bots start at world spawn.
// --night sets the time to midnight before each run instead: the hard case for staying alive.
// --at "x z" moves the centre of --spread (default 0 0); give values starting with "-" as --at=-100,50.
// --nether starts every run in the Nether instead (within --spread blocks of --at); --end on the End's island.
// --dragon (with --end) closes the exit portal, takes the dragon egg away and summons a new dragon,
// to test the fight in a world whose dragon is already dead.
// --then "effect give @s minecraft:hunger 2 200; damage @s 8" sends server commands once the bot is
// in place, @s standing for its name: to start a turn hungry or hurt.
// --before "forceload add ...; fill ... stone" sends server commands before the bot is moved (then
// waits 4 s), @s standing for its name: to build the spot --tp takes it to (forceload it first: a
// fill where no chunk is loaded fails).
// --no-reflexes runs without the reflex layer, for comparison.
// --pause-at N makes the Nth LLM call fail with a usage limit that resets --pause-secs later
// (default 30; the agent adds a minute of slack), to watch the bot dig in and back out.
//
// Learned skills: all runs share one skills folder (--skills-dir, default a new temporary folder),
// so the first run writes the scripted provider's skills and later runs load them from disk and call
// them without defining them again. The table shows, per run, skills defined / saved / learned-skill
// calls that worked (and failed). --skills-dir ./skills would write into the project's own library.

import fs from 'node:fs';
import { Vec3 } from 'vec3';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import type { Bot } from 'mineflayer';
import type { LLMProvider, LLMRequest } from '../../src/llm/types.js';
import { UsageLimitError } from '../../src/llm/types.js';
import { runAgent } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { ScriptedProvider } from '../../src/llm/scripted.js';
import { log } from '../../src/log/logger.js';

const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '1' },
    spread: { type: 'string' },
    tp: { type: 'string' },
    day: { type: 'boolean', default: false },
    night: { type: 'boolean', default: false },
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    'max-turns': { type: 'string', default: '30' },
    viewer: { type: 'boolean', default: false },
    'no-reflexes': { type: 'boolean', default: false },
    'pause-at': { type: 'string' },
    'pause-secs': { type: 'string', default: '30' },
    'skills-dir': { type: 'string' },
    until: { type: 'string', default: 'stone_pickaxe' },
    from: { type: 'string' },
    give: { type: 'string' },
    nether: { type: 'boolean', default: false },
    end: { type: 'boolean', default: false },
    'end-platform': { type: 'boolean', default: false },
    dragon: { type: 'boolean', default: false },
    at: { type: 'string' },
    then: { type: 'string' },
    before: { type: 'string' },
  },
});
const skillsDir = path.resolve(values['skills-dir'] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'mc-agent-skills-')));

/** Learned-skill activity of one run, from its turn log. */
function skillActivity(logFile: string): string {
  let defined = 0;
  let saved = 0;
  let ok = 0;
  let failed = 0;
  for (const line of fs.readFileSync(logFile, 'utf8').split('\n')) {
    if (!line) continue;
    const r = JSON.parse(line) as { type: string; kind?: string; skillsDefined?: Array<{ ok: boolean }>; skillCalls?: Array<{ ok: boolean }> };
    if (r.type === 'event' && r.kind === 'skill_saved') saved++;
    if (r.type !== 'turn') continue;
    defined += (r.skillsDefined ?? []).filter((d) => d.ok).length;
    for (const c of r.skillCalls ?? []) c.ok ? ok++ : failed++;
  }
  return `${defined}/${saved}/${ok}${failed ? ` (${failed} failed)` : ''}`;
}

/** Scripted provider whose Nth call hits a (fake) usage limit. */
class PausingProvider implements LLMProvider {
  readonly name = 'scripted';
  private calls = 0;
  constructor(
    private readonly inner: LLMProvider,
    private readonly at: number,
    private readonly secs: number,
  ) {}
  async complete(req: LLMRequest) {
    if (++this.calls === this.at) {
      throw new UsageLimitError('Simulated usage limit (test)', new Date(Date.now() + this.secs * 1000), 'five_hour');
    }
    return this.inner.complete(req);
  }
}

const runs = Number(values.runs);
const spread = values.spread ? Number(values.spread) : undefined;
const tp = values.tp?.trim();
const [cx, cz] = (values.at ?? '0 0').trim().split(/[\s,]+/);
const cmdFile = path.resolve(values['server-cmd']!);
if ((spread !== undefined || tp || values.day || values.night || values.nether || values.end || values.then || values.before) && !fs.existsSync(cmdFile)) {
  console.error(`--spread, --tp, --day and --night need the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}

async function teleport(bot: Bot, command: string): Promise<void> {
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  fs.appendFileSync(cmdFile, `${command}\n`);
  await Promise.race([moved, new Promise((_, rej) => setTimeout(() => rej(new Error('teleport timed out')), 15_000))]);
  // A far spot nobody has been to: the server makes its chunks first, which on a busy machine takes
  // longer than mineflayer's 10 s wait (two ore bench runs and a torch check lost their run to it).
  for (let tries = 1; ; tries++) {
    try {
      await bot.waitForChunksToLoad();
      break;
    } catch (err) {
      if (tries >= 4) throw err;
    }
  }
  // Let the server finish sending entities and the bot settle onto the ground.
  await new Promise((r) => setTimeout(r, 2000));
}

interface RunReport {
  name: string;
  ok: boolean;
  milestones: string;
  turns: number;
  llmCalls: number;
  deaths: number;
  causes?: string;
  reflexes?: string;
  /** learned skills: defined / saved / calls ok */
  skills?: string;
  seconds: number;
  start?: string;
  error?: string;
  logFile?: string;
}

const reports: RunReport[] = [];
for (let i = 0; i < runs; i++) {
  const name = `Smoke${Math.random().toString(16).slice(2, 7)}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-agent-it-'));
  const argv = ['--provider', 'scripted', '--max-turns', values['max-turns']!, '--fresh', '--until', values.until!];
  if (values.from) argv.push('--from', values.from);
  if (values.viewer) argv.push('--viewer');
  if (values['no-reflexes']) argv.push('--no-reflexes');
  const config = loadConfig(argv, { ...process.env, DATA_DIR: dataDir, MC_USERNAME: name, SKILLS_DIR: skillsDir });

  log.info(`=== Run ${i + 1}/${runs}: ${name} (data ${dataDir}) ===`);
  const t0 = Date.now();
  let start: string | undefined;
  const reflexCounts = new Map<string, number>();
  try {
    const pauseAt = values['pause-at'] ? Number(values['pause-at']) : undefined;
    const res = await runAgent(config, {
      provider: pauseAt ? new PausingProvider(new ScriptedProvider(), pauseAt, Number(values['pause-secs'])) : new ScriptedProvider(),
      onStart: (agent) => {
        const orig = agent.event.bind(agent);
        agent.event = (type, data) => {
          if (type === 'reflex' && data.note) reflexCounts.set(String(data.name), (reflexCounts.get(String(data.name)) ?? 0) + 1);
          orig(type, data);
        };
      },
      onSpawn: async (bot) => {
        if (values.day) fs.appendFileSync(cmdFile, 'time set day\n');
        if (values.night) fs.appendFileSync(cmdFile, 'time set midnight\n');
        // The kit first, where the bot spawned: given after the teleport, the bot would stand in a
        // fortress or on the End island for seconds without armour before the reflexes start.
        for (const entry of (values.give ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
          const [item, n] = entry.split(/\s+/);
          fs.appendFileSync(cmdFile, `give ${bot.username} minecraft:${item} ${n ?? 1}\n`);
        }
        if (values.give) {
          await new Promise((r) => setTimeout(r, 1500));
          // Arrive wearing it, as a player would.
          const slots: Array<[RegExp, 'head' | 'torso' | 'legs' | 'feet' | 'off-hand']> = [
            [/_helmet$/, 'head'], [/_chestplate$/, 'torso'], [/_leggings$/, 'legs'], [/_boots$/, 'feet'], [/^shield$/, 'off-hand'],
          ];
          for (const [re, dest] of slots) {
            const item = bot.inventory.items().find((i) => re.test(i.name));
            if (item) await bot.equip(item, dest).catch(() => {});
          }
        }
        if (values.end && !tp) {
          // Arrows an earlier test bot shot are saved in flight when the server stops, and fly on once
          // their chunk loads again: one blew up a crystal 2 s after a bench bot got there and killed
          // it at full health in iron armour. So the middle of the island loaded first, and them gone.
          const area = '-96 -96 96 96';
          fs.appendFileSync(cmdFile, `execute in minecraft:the_end run forceload add ${area}\n`);
          await new Promise((r) => setTimeout(r, 3000));
          for (const t of ['arrow', 'spectral_arrow', 'snowball', 'egg', 'trident', 'fireball', 'small_fireball', 'dragon_fireball']) {
            fs.appendFileSync(cmdFile, `execute in minecraft:the_end run kill @e[type=minecraft:${t}]\n`);
          }
          fs.appendFileSync(cmdFile, `execute in minecraft:the_end run forceload remove ${area}\n`);
          await new Promise((r) => setTimeout(r, 500));
        }
        if (values.before) {
          for (const c of values.before.split(';').map((x) => x.trim()).filter(Boolean)) fs.appendFileSync(cmdFile, `${c.replace(/@s\b/g, bot.username)}\n`);
          await new Promise((r) => setTimeout(r, 4000));
        }
        if (tp) await teleport(bot, values.nether ? `execute in minecraft:the_nether run tp ${bot.username} ${tp}` : `tp ${bot.username} ${tp}`);
        else if (values.end && values['end-platform']) {
          // Where a player coming through an End portal arrives: the obsidian platform the game
          // makes at (100, 48, 0), five by five, three blocks of air cleared over it, facing west
          // towards the island.
          fs.appendFileSync(cmdFile, 'execute in minecraft:the_end run fill 98 48 -2 102 48 2 minecraft:obsidian\n');
          fs.appendFileSync(cmdFile, 'execute in minecraft:the_end run fill 98 49 -2 102 51 2 minecraft:air\n');
          await new Promise((r) => setTimeout(r, 1000));
          await teleport(bot, `execute in minecraft:the_end run tp ${bot.username} 100.5 49 0.5 90 0`);
        } else if (values.end) {
          // Onto the End's main island, within --spread blocks of --at (default the middle): on the
          // ground below 75, not on a pillar's top beside its crystal.
          await teleport(bot, `execute in minecraft:the_end run spreadplayers ${cx} ${cz} 0 ${spread ?? 40} under 75 false ${bot.username}`);
        } else if (values.nether) {
          // Into the Nether, on solid ground under the roof, within --spread blocks of --at (default 0 0).
          await teleport(bot, `execute in minecraft:the_nether run spreadplayers ${cx} ${cz} 0 ${spread ?? 200} under 110 false ${bot.username}`);
        } else if (spread !== undefined) await teleport(bot, `spreadplayers ${cx} ${cz} 0 ${spread} false ${bot.username}`);
        if (values.end && values.dragon) {
          // A dragon to fight in a world whose dragon is dead: close the exit portal, take the egg
          // away (both count as a win) and summon a new one. Once the bot is there, so the chunks
          // in the middle are loaded.
          for (const c of [
            'kill @e[type=minecraft:ender_dragon]',
            // What an earlier test bot dropped when it died here (chunks out of sight keep it).
            'execute in minecraft:the_end run kill @e[type=minecraft:item,x=0,y=64,z=0,distance=..160]',
            'execute in minecraft:the_end run fill -4 30 -4 4 100 4 minecraft:air replace minecraft:end_portal',
            'execute in minecraft:the_end run fill -4 30 -4 4 100 4 minecraft:air replace minecraft:dragon_egg',
            // What earlier test bots built or poured round the fountain (cobblestone in the pit under
            // the perch, water from the enderman reflex): a first fight finds none of it.
            'execute in minecraft:the_end run fill -20 60 -20 20 75 20 minecraft:air replace minecraft:cobblestone',
            'execute in minecraft:the_end run fill -20 60 -20 20 75 20 minecraft:air replace minecraft:water',
            // A summoned dragon starts hovering in place for good; phase 0 is the circling of a real fight.
            'execute in minecraft:the_end run summon minecraft:ender_dragon 0 110 0 {DragonPhase:0}',
          ]) fs.appendFileSync(cmdFile, `${c}\n`);
          await new Promise((r) => setTimeout(r, 1500));
          // A crystal back on every pillar, as in a first fight (earlier runs shot them off): the ten
          // pillars stand 42 blocks out, each with a bedrock block on top that the crystal sits on.
          await Promise.race([bot.waitForChunksToLoad(), new Promise((r) => setTimeout(r, 10_000))]);
          let placed = 0;
          for (let i = 0; i < 10; i++) {
            const a = 2 * (-Math.PI + (Math.PI / 10) * i);
            const x = Math.floor(42 * Math.cos(a));
            const z = Math.floor(42 * Math.sin(a));
            let top: number | undefined;
            for (let y = 130; y > 50 && top === undefined; y--) if (bot.blockAt(new Vec3(x, y, z))?.name === 'bedrock') top = y;
            if (top === undefined) continue;
            const has = Object.values(bot.entities).some((e) => e.name === 'end_crystal' && Math.hypot(e.position.x - (x + 0.5), e.position.z - (z + 0.5)) < 1.5);
            if (has) continue;
            fs.appendFileSync(cmdFile, `execute in minecraft:the_end run summon minecraft:end_crystal ${x + 0.5} ${top + 1} ${z + 0.5}\n`);
            placed++;
          }
          log.info(`dragon fight set up: ${placed} crystals put back on their pillars`);
          await new Promise((r) => setTimeout(r, 1000));
        }
        // An Overworld start is this player's home, as world spawn is for a new player: a death
        // respawns here, not at the world's spawn thousands of blocks away.
        if ((tp || spread !== undefined) && /overworld/.test(String(bot.game.dimension))) {
          const at = bot.entity.position.floored();
          fs.appendFileSync(cmdFile, `spawnpoint ${bot.username} ${at.x} ${at.y} ${at.z}\n`);
        }
        // What earlier test bots dropped when they died here: chunks out of sight keep it, and a
        // second kit lying about would make the stage easier than it is.
        if (values.give) fs.appendFileSync(cmdFile, `execute at ${bot.username} run kill @e[type=minecraft:item,distance=..96]\n`);
        if (values.then) {
          for (const c of values.then.split(';').map((x) => x.trim()).filter(Boolean)) fs.appendFileSync(cmdFile, `${c.replace(/@s\b/g, bot.username)}\n`);
          await new Promise((r) => setTimeout(r, 2500));
        }
        start = bot.entity.position.floored().toString();
        log.info(`${name} starting at ${start}`);
        if (process.env.DEBUG) {
          // Position trace, to see how a fall or a stuck spot came about.
          const timer = setInterval(() => {
            const e = bot.entity;
            if (!e) return;
            const p = e.position;
            log.debug(
              `trace ${p.x.toFixed(1)} ${p.y.toFixed(1)} ${p.z.toFixed(1)} vy=${e.velocity.y.toFixed(2)} ground=${e.onGround} hp=${Math.round(bot.health)} moving=${bot.pathfinder?.isMoving() ?? '-'} on=${bot.blockAt(p.offset(0, -0.5, 0))?.name}`,
            );
          }, 250);
          bot.once('end', () => clearInterval(timer));
        }
      },
    });
    const s = res.progress.stats;
    reports.push({
      name,
      // Done, not set aside: a stage set aside also moves the index to the end.
      ok: res.progress.milestoneIndex >= res.milestones && res.progress.completed.some((c) => c.id === values.until),
      milestones: `${new Set(res.progress.completed.map((c) => c.id)).size}/${res.milestones}${res.progress.setAside?.length ? ` (set aside: ${res.progress.setAside.join(', ')})` : ''}`,
      turns: res.outcome.turns,
      llmCalls: s.llmCalls,
      deaths: s.deaths,
      causes: s.deathLog.map((d) => d.cause).join('; ') || undefined,
      reflexes: [...reflexCounts].map(([k, v]) => `${k}×${v}`).join(' ') || undefined,
      skills: skillActivity(res.logFile),
      seconds: Math.round((Date.now() - t0) / 1000),
      start,
      logFile: res.logFile,
    });
  } catch (err) {
    reports.push({
      name,
      ok: false,
      milestones: '?',
      turns: 0,
      llmCalls: 0,
      deaths: 0,
      seconds: Math.round((Date.now() - t0) / 1000),
      start,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  // Give the server a moment to drop the old player before the next login.
  await new Promise((r) => setTimeout(r, 1500));
}

console.log(`\nResults (learned skills: defined/saved/calls that worked; library ${skillsDir}):`);
console.table(reports.map(({ logFile: _l, ...r }) => r));
for (const r of reports) if (r.logFile) console.log(`${r.name}: ${r.logFile}`);
const passed = reports.filter((r) => r.ok).length;
console.log(`${passed}/${reports.length} runs reached ${values.until}.`);
process.exit(passed === reports.length ? 0 : 1);
