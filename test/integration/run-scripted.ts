// End-to-end smoke test against a real server, with no LLM: the ScriptedProvider plays the
// phase-1 curriculum (logs → crafting table → wooden pickaxe → stone pickaxe) through the same
// loop, sandbox and skills the LLM uses. Each run uses a brand-new player (empty inventory) and a
// fresh data dir.
//
//   npm run test:integration -- [--runs 3] [--spread 1500] [--max-turns 30] [--until stone_pickaxe] [--viewer]
//
// --until sets the last milestone of the run (default stone_pickaxe; the scripted provider knows
// the way up to water_bucket).
//
// --tp "x y z" starts every run at that spot instead (to replay a hard start).
// --day sets the time to morning before each run, like the start of a new world.
// --spread N teleports each bot to a random surface spot within N blocks of 0,0 by writing a
// /spreadplayers command into the server's console pipe (--server-cmd, default server/cmd.txt,
// as created by the start command in the README). Without it, bots start at world spawn.
// --night sets the time to midnight before each run instead: the hard case for staying alive.
// --no-reflexes runs without the reflex layer, for comparison.
// --pause-at N makes the Nth LLM call fail with a usage limit that resets --pause-secs later
// (default 30; the agent adds a minute of slack), to watch the bot dig in and back out.
//
// Learned skills: all runs share one skills folder (--skills-dir, default a new temporary folder),
// so the first run writes the scripted provider's skills and later runs load them from disk and call
// them without defining them again. The table shows, per run, skills defined / saved / learned-skill
// calls that worked (and failed). --skills-dir ./skills would write into the project's own library.

import fs from 'node:fs';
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
const cmdFile = path.resolve(values['server-cmd']!);
if ((spread !== undefined || tp || values.day || values.night) && !fs.existsSync(cmdFile)) {
  console.error(`--spread, --tp, --day and --night need the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}

async function teleport(bot: Bot, command: string): Promise<void> {
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  fs.appendFileSync(cmdFile, `${command}\n`);
  await Promise.race([moved, new Promise((_, rej) => setTimeout(() => rej(new Error('teleport timed out')), 15_000))]);
  await bot.waitForChunksToLoad();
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
        if (tp) await teleport(bot, `tp ${bot.username} ${tp}`);
        else if (spread !== undefined) await teleport(bot, `spreadplayers 0 0 0 ${spread} false ${bot.username}`);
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
      ok: res.progress.milestoneIndex >= res.milestones,
      milestones: `${res.progress.milestoneIndex}/${res.milestones}`,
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
