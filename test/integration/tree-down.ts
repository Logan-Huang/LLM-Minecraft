// Down from a tall tree: a bot with an iron pickaxe and no axe, put by day on the leaves of a giant
// jungle tree the test builds where it lands (a trunk two by two and 30 high, a canopy of leaves
// ten by ten from 24 to 26 over the ground, as the one at -12000 8000 that the spider check's bot
// got stuck on), calls explore('random', 48) up to 3 times (55 s each, as the agent's actions run).
// PASS if it ends off the tree, on the ground (or a hill beside it), with no fall damage. Reflexes on, as in a run. --natural: no build,
// on top of whatever stands highest at the place. Needs a test server's console pipe.
//   npx tsx test/integration/tree-down.ts --server-cmd server4/cmd.txt [--x 3100576 --z 3299456] [--natural]
// (by default a fresh place each run in plains, so no run lands on an earlier run's tree; the tree
// goes up only where the ground is flat to 2 blocks for 14 round, the trunk the one way down)
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { ControlLock } from '../../src/agent/control.js';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import type { DeathRecord } from '../../src/goals/progress.js';
import { log } from '../../src/log/logger.js';
import { Reflexes, type ReflexHost } from '../../src/reflex/index.js';
import { explore } from '../../src/skills/base.js';
import { upATree } from '../../src/skills/progression.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    x: { type: 'string', default: String(3100576 + 48 * Math.floor(Math.random() * 40)) },
    z: { type: 'string', default: '3299456' },
    natural: { type: 'boolean', default: false },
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
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Tree${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  for (const item of ['iron_sword', 'iron_pickaxe', 'cooked_beef 16', 'cobblestone 64']) cmd(`give ${name} ${item}`);
  cmd('time set 1000');
  cmd(`effect give ${name} instant_health 1 10`);
  // Flat ground (2 blocks up or down for 14 round) for the built tree: off its canopy, the trunk
  // is the one way down. Each try 160 blocks further east.
  const surfaceY = (x: number, z: number) => {
    for (let y = Math.floor(bot.entity.position.y) + 20; y > bot.entity.position.y - 30; y--) {
      const b = bot.blockAt(new Vec3(x, y, z));
      if (b && b.boundingBox === 'block') return y;
    }
    return -999;
  };
  for (let attempt = 0; attempt < 8; attempt++) {
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`spreadplayers ${X + attempt * 160} ${Z} 0 1 false ${name}`);
    await Promise.race([moved, sleep(15_000)]);
    await bot.waitForChunksToLoad();
    await sleep(3000);
    if (values.natural) break;
    const g = bot.entity.position.floored();
    const ys: number[] = [];
    for (let dx = -12; dx <= 16; dx += 2) for (let dz = -12; dz <= 16; dz += 2) ys.push(surfaceY(g.x + dx, g.z + dz));
    const spread = Math.max(...ys) - Math.min(...ys);
    log.info(`spot ${attempt + 1} at ${g}: ground ${Math.min(...ys)} to ${Math.max(...ys)}`);
    if (spread <= 4 && Math.min(...ys) > -999) break;
  }
  if (!values.natural) {
    // The real ground, under any tree the bot landed on.
    let g = bot.entity.position.floored();
    while (g.y > -60 && /_leaves$|_log$|^air$|^vine$/.test(bot.blockAt(g.offset(0, -1, 0))?.name ?? '')) g = g.offset(0, -1, 0);
    const [x0, z0] = [g.x + 3, g.z + 3];
    cmd(`fill ${x0 - 5} ${g.y} ${z0 - 5} ${x0 + 6} ${g.y + 30} ${z0 + 6} air`);
    cmd(`fill ${x0} ${g.y} ${z0} ${x0 + 1} ${g.y + 29} ${z0 + 1} jungle_log`);
    cmd(`fill ${x0 - 4} ${g.y + 24} ${z0 - 4} ${x0 + 5} ${g.y + 26} ${z0 + 5} jungle_leaves[persistent=true] keep`);
    await sleep(1500);
    cmd(`tp ${name} ${x0 - 3} ${g.y + 27} ${z0 - 3}`);
    await sleep(3000);
  }
  const host = new Host();
  const reflexes = new Reflexes(bot, mcData, host);
  reflexes.start();
  let worst = 0;
  let last = bot.health;
  bot.on('health', () => {
    if (bot.health < last) worst = Math.max(worst, last - bot.health);
    last = bot.health;
  });
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
  });
  const start = bot.entity.position.floored();
  const tree = upATree(bot);
  log.info(`at ${start}: ${tree ? `up a tree, ${tree.height} over the ground at y ${tree.ground}` : 'not up a tree'}`);
  const t0 = Date.now();
  let turn = 0;
  // Off the tree: standing on something that is not tree, not high over the ground (a hill beside it counts).
  const onGround = () => tree !== undefined && bot.entity.onGround && !upATree(bot, 3) && !/_leaves$|_log$/.test(bot.blockAt(bot.entity.position.floored().offset(0, -1, 0))?.name ?? '');
  while (turn < 3 && !deaths && tree && !onGround()) {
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
      result = String(await explore(ctx, 'random', 48));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    } finally {
      host.acting = false;
      release();
    }
    log.info(`turn ${turn} (${Math.round((Date.now() - t0) / 1000)} s): at ${bot.entity.position.floored()}, health ${bot.health.toFixed(1)}, ${Math.round(bot.entity.position.distanceTo(start))} blocks from the start | ${result.slice(0, 300)}`);
    await sleep(1000);
  }
  reflexes.stop();
  const still = onGround() ? undefined : { height: Math.round(bot.entity.position.y - (tree?.ground ?? 0)) };
  const where = bot.blockAt(bot.entity.position.floored().offset(0, -1, 0))?.name;
  const hurt = worst >= 1;
  const ok = !still && !deaths && !hurt && tree !== undefined;
  log.info(`${ok ? 'PASS' : 'FAIL'} tree-down: ${tree ? `from ${tree.height} up` : 'not up a tree at the start'}; ${still ? `still on the tree, ${still.height} over its foot` : `off it, on ${where}`} after ${turn} turns (${Math.round((Date.now() - t0) / 1000)} s); worst single loss ${worst.toFixed(1)} health; deaths ${deaths}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
