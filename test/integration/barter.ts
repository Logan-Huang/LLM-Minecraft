// Bartering with piglins, against a real server, no LLM: barterWithPiglins hands gold ingots, one at a
// time, to adult piglins in plain sight and picks up what they throw back (see src/skills/barter.ts).
//
//   npx tsx test/integration/barter.ts [--server-cmd server/cmd.txt] [--ingots 6]
//
// In the Nether at x 9300, z -9300, y 100: a blackstone floor 15 by 15 walled and roofed with glass,
// mobs not spawning, Easy. Three adult piglins stand 5 blocks east, west and north of the bot, a baby
// 5 blocks south. The bot wears a golden helmet and holds an iron sword, with 10 gold ingots and some
// bread; the reflexes run. One call, barterWithPiglins(--ingots), 90 s. Passes when it hands over at
// least 3 ingots, comes back with something for them (the game's barter table always pays something),
// no ingot goes to the baby (babies take gold and give nothing), the bot loses no health (no piglin
// turned on it) and the sword is back in its hand.
//
//   npx tsx test/integration/barter.ts --plan
//
// With --plan the call is the scripted plans' barter step (BARTER in src/llm/scripted.ts: in the
// Nether, gold worn, ingots carried and piglins in sight), run in the sandbox as a turn runs it, 60 s;
// the same pass rules, with up to 16 ingots offered.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import type { Entity } from 'prismarine-entity';
import { ControlLock } from '../../src/agent/control.js';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem, formatDelta, inventoryCounts, inventoryDelta } from '../../src/bot/inventory.js';
import { loadConfig } from '../../src/config.js';
import type { DeathRecord } from '../../src/goals/progress.js';
import { log } from '../../src/log/logger.js';
import { Reflexes, type ReflexHost } from '../../src/reflex/index.js';
import pathfinderPkg from 'mineflayer-pathfinder';
import { haltBot } from '../../src/bot/halt.js';
import { BARTER } from '../../src/llm/scripted.js';
import { runSandboxed } from '../../src/sandbox/runner.js';
import { barterWithPiglins } from '../../src/skills/barter.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    ingots: { type: 'string', default: '6' },
    plan: { type: 'boolean', default: false },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const nether = (c: string) => cmd(`execute in minecraft:the_nether run ${c}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 9300, Y = 100, Z = -9300;
const INGOTS = Math.max(1, Number(values.ingots) || 6);

class Host implements ReflexHost {
  readonly control = new ControlLock();
  acting = false;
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
    this.abort?.abort(new Error(reason));
  }
  note(text: string) {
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
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Brtr${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  const until = async (done: () => boolean, ms: number) => {
    for (const end = Date.now() + ms; !done() && Date.now() < end; ) await sleep(250);
  };
  cmd('gamerule spawn_mobs false');
  cmd('difficulty easy');
  cmd(`gamemode survival ${name}`);
  nether(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  await sleep(2000);
  nether(`fill ${X - 8} ${Y - 1} ${Z - 8} ${X + 8} ${Y + 5} ${Z + 8} glass`);
  nether(`fill ${X - 7} ${Y - 1} ${Z - 7} ${X + 7} ${Y - 1} ${Z + 7} blackstone`);
  nether(`fill ${X - 7} ${Y} ${Z - 7} ${X + 7} ${Y + 4} ${Z + 7} air`);
  nether(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..24]`);
  await sleep(1000);
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  nether(`tp ${name} ${X + 0.5} ${Y} ${Z + 0.5} 0 0`);
  await Promise.race([moved, sleep(15_000)]);
  await until(() => /nether/.test(String(bot.game?.dimension ?? '')) && bot.entity.position.distanceTo(new Vec3(X + 0.5, Y, Z + 0.5)) < 1.5, 40_000);
  await until(() => bot.blockAt(new Vec3(X, Y - 1, Z))?.name === 'blackstone', 20_000);
  cmd(`clear ${name}`);
  cmd(`effect clear ${name}`);
  await sleep(500);
  cmd(`item replace entity ${name} armor.head with golden_helmet`);
  for (const [item, n] of [['iron_sword', 1], ['gold_ingot', 10], ['bread', 8]] as const) cmd(`give ${name} ${item} ${n}`);
  await until(() => countItem(bot, 'gold_ingot') === 10 && countItem(bot, 'bread') === 8 && bot.inventory.slots[5]?.name === 'golden_helmet', 20_000);
  const sword = bot.inventory.items().find((i) => i.name === 'iron_sword');
  if (sword) await bot.equip(sword, 'hand');
  for (const [dx, dz] of [[5, 0], [-5, 0], [0, -5]]) nether(`summon piglin ${X + dx + 0.5} ${Y} ${Z + dz + 0.5} {PersistenceRequired:1b}`);
  nether(`summon piglin ${X + 0.5} ${Y} ${Z + 5.5} {PersistenceRequired:1b,IsBaby:1b}`);
  await until(() => Object.values(bot.entities).filter((e) => e.name === 'piglin').length >= 4, 10_000);
  await sleep(2000);
  const piglins = Object.values(bot.entities).filter((e) => e.name === 'piglin');
  const baby = (e: Entity) => (e as unknown as { metadata?: unknown[] }).metadata?.[17] === true;
  log.info(`${piglins.length} piglins (${piglins.filter(baby).length} baby); holding ${bot.heldItem?.name}, head ${bot.inventory.slots[5]?.name}, health ${bot.health}`);

  // Whom the bot used an ingot on.
  const targets: string[] = [];
  const activate = bot.activateEntity.bind(bot);
  bot.activateEntity = (async (e: Entity) => {
    targets.push(baby(e) ? 'baby' : 'adult');
    return activate(e);
  }) as typeof bot.activateEntity;
  let minHealth = bot.health;
  const onHealth = () => {
    minHealth = Math.min(minHealth, bot.health);
  };
  bot.on('health', onHealth);
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
  });

  reflexes.start();
  await reflexes.waitForCalm(15_000);
  const before = inventoryCounts(bot);
  const release = await host.control.acquire('action');
  host.acting = true;
  const ac = new AbortController();
  host.abort = ac;
  const ctx: SkillContext = { bot, mcData, signal: ac.signal, deadline: Date.now() + 90_000, log: (m) => log.info(`  ${m}`) };
  const t0 = Date.now();
  let res = '';
  let ok = false;
  try {
    if (values.plan) {
      const skills = new SkillRegistry();
      const r = await runSandboxed({
        code: `${BARTER}\nreturn 'no trade';`,
        timeoutMs: 60_000,
        interrupt: ac.signal,
        globals: (rt) => {
          const bound = skills.bind({ bot, mcData, signal: rt.signal, deadline: rt.deadline, log: rt.log });
          return { ...bound, skills: bound, bot, mcData, Vec3, goals: pathfinderPkg.goals, recall: () => undefined };
        },
        onFinish: () => haltBot(bot),
      });
      res = String((r.ok ? r.returnValue : r.error) ?? '');
      ok = r.ok && /^handed/.test(res);
    } else {
      res = await barterWithPiglins(ctx, INGOTS);
      ok = true;
    }
  } catch (e) {
    res = (e as Error).message;
  } finally {
    host.acting = false;
    release();
  }
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  const delta = inventoryDelta(before, inventoryCounts(bot));
  const given = -(delta.gold_ingot ?? 0);
  delete delta.gold_ingot;
  const gains = Object.fromEntries(Object.entries(delta).filter(([, n]) => n > 0));
  const babies = targets.filter((t) => t === 'baby').length;
  void ctx;
  const pass = ok && given >= 3 && Object.keys(gains).length > 0 && babies === 0 && minHealth >= 20 && deaths === 0 && bot.heldItem?.name === 'iron_sword';
  log.info(
    `${pass ? 'PASS' : 'FAIL'} barter: ${ok ? 'OK' : 'FAILED'} in ${secs} s → ${res.slice(0, 300)} | ingots given ${given} of ${values.plan ? 'up to 16 (the plan step)' : INGOTS}, used on ${targets.length} (${babies} baby), back: ${formatDelta(gains)}, lowest health ${minHealth}, deaths ${deaths}, holding ${bot.heldItem?.name}`,
  );
  reflexes.stop();
  bot.off('health', onHealth);
  cmd(`clear ${name}`);
  nether(`kill @e[type=!player,x=${X},y=${Y},z=${Z},distance=..24]`);
  nether(`forceload remove ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  cmd('gamerule spawn_mobs true');
  await sleep(500);
  bot.quit();
  setTimeout(() => process.exit(pass ? 0 : 1), 300);
}

main().catch((e) => {
  console.error(e);
  cmd('gamerule spawn_mobs true');
  process.exit(1);
});
