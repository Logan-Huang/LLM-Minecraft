// Night string hunt: a bot in iron armour with an iron sword, put on the surface at nightfall far
// from where anything has been, calls getString(3) turn after turn (55 s each, as the agent's
// actions run) until it has 3 string or the night is over. Reflexes on, as in a run. Needs a test
// server's console pipe.
//   npx tsx test/integration/spiders.ts --server-cmd server4/cmd.txt [--x 12000 --z 12000]
// (a negative place with '=': --x=-12000)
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
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    x: { type: 'string', default: '12000' },
    z: { type: 'string', default: '12000' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = Number(values.x), Z = Number(values.z);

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
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Spider${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  for (const item of ['iron_sword', 'shield', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'cooked_beef 16', 'cobblestone 64', 'iron_pickaxe']) cmd(`give ${name} ${item}`);
  cmd('time set 13000');
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`spreadplayers ${X} ${Z} 0 1 false ${name}`);
  await Promise.race([moved, sleep(15_000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
  for (const piece of ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'] as const) {
    const it = bot.inventory.items().find((i) => i.name === piece);
    if (it) await bot.equip(it, piece === 'iron_helmet' ? 'head' : piece === 'iron_chestplate' ? 'torso' : piece === 'iron_leggings' ? 'legs' : 'feet').catch(() => {});
  }
  const shield = bot.inventory.items().find((i) => i.name === 'shield');
  if (shield) await bot.equip(shield, 'off-hand').catch(() => {});
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  reflexes.start();
  let deaths = 0;
  // Where it was over the last 20 s, each half second, printed on a death (a fall leaves no other trace).
  const trail: string[] = [];
  const watch = setInterval(() => {
    const p = bot.entity.position;
    trail.push(`${p.x.toFixed(1)},${p.y.toFixed(1)},${p.z.toFixed(1)}${bot.entity.onGround ? '' : '~'} h${Math.round(bot.health)}`);
    if (trail.length > 40) trail.shift();
  }, 500);
  let lastHealth = bot.health;
  bot.on('health', () => {
    if (lastHealth - bot.health >= 5) log.info(`  lost ${(lastHealth - bot.health).toFixed(1)} health at once; the last 20 s, each half second (~ off the ground): ${trail.join(' ')}`);
    lastHealth = bot.health;
  });
  bot.on('death', () => {
    deaths++;
    log.info(`  died; the last 20 s, each half second (~ off the ground): ${trail.join(' ')}`);
  });
  const skill = new SkillRegistry().get('getString')!;
  const t0 = Date.now();
  const start = bot.entity.position.floored();
  log.info(`at ${start} (time ${bot.time.timeOfDay})`);
  let turn = 0;
  while (countItem(bot, 'string') < 3 && !deaths && bot.time.timeOfDay >= 12_500 && bot.time.timeOfDay <= 23_000 && turn < 14) {
    turn++;
    await reflexes.waitForCalm(30_000);
    const release = await host.control.acquire('action');
    host.acting = true;
    host.abort = new AbortController();
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: host.abort.signal,
      deadline: Date.now() + 55_000,
      log: (...args: unknown[]) => log.info(`  ${args.map(String).join(' ')}`),
    };
    let result: string;
    try {
      result = String(await skill.run(ctx, 3));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    } finally {
      host.acting = false;
      release();
    }
    const spiders = Object.values(bot.entities).filter((e) => e.name === 'spider').length;
    log.info(`turn ${turn} (${Math.round((Date.now() - t0) / 1000)} s, time ${bot.time.timeOfDay}): string ${countItem(bot, 'string')}, health ${bot.health.toFixed(1)}, ${spiders} spiders known, ${Math.round(bot.entity.position.distanceTo(start))} blocks from the start | ${result.slice(0, 200)}`);
    await sleep(1000);
  }
  reflexes.stop();
  const str = countItem(bot, 'string');
  const ok = str >= 3 && deaths === 0;
  log.info(`${ok ? 'PASS' : 'FAIL'} spiders: ${str} string in ${turn} turns (${Math.round((Date.now() - t0) / 1000)} s), deaths ${deaths}, interrupts ${host.interrupts.length}`);
  clearInterval(watch);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
