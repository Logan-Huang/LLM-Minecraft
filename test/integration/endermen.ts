// huntEndermen against a real server, no LLM: the bot stares an enderman down, digs a pit two deep
// and fights it from there, where it can't hit back.
//
//   npm run test:endermen -- [--server-cmd server/cmd.txt]
//
// Builds a netherrack room in the sky at x/z 6000 (21 x 21 inside, 4 high, roofed so that daylight
// doesn't make the endermen teleport about, lit so that nothing else spawns), puts the bot in the
// middle with a diamond pickaxe, an iron sword and iron armour, and summons endermen 8 blocks off.
// Two cases: one enderman at full health; two at 13 health (how the pearl run died: in the open,
// a second one joined, and it went from 13 to 0 in six seconds).

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' } } });
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 6000, R = 10, F = 154; // centre, half-width inside, floor top

function build(): void {
  cmd(`forceload add ${C - 16} ${C - 16} ${C + 16} ${C + 16}`);
  cmd(`fill ${C - R - 1} ${F - 5} ${C - R - 1} ${C + R + 1} ${F + 5} ${C + R + 1} netherrack`);
  cmd(`fill ${C - R} ${F + 1} ${C - R} ${C + R} ${F + 4} ${C + R} air`);
  cmd(`fill ${C - R} ${F + 4} ${C - R} ${C + R} ${F + 4} ${C + R} light[level=15]`);
  cmd(`kill @e[type=!player,x=${C},y=${F},z=${C},distance=..30]`);
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Ender${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  let deaths = 0;
  bot.on('death', () => {
    deaths++;
  });
  cmd(`gamemode survival ${name}`);
  const hunt = new SkillRegistry().get('huntEndermen')!;
  const results: Array<{ name: string; ok: boolean; detail: string }> = [];

  for (const c of [
    { name: 'one-enderman', count: 1, damage: 0 },
    { name: 'two-endermen-at-13', count: 2, damage: 7 },
  ]) {
    build();
    cmd(`clear ${name}`);
    for (const item of ['diamond_pickaxe', 'iron_sword', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'cooked_beef 16']) cmd(`give ${name} ${item}`);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${C + 0.5} ${F + 1} ${C + 0.5}`);
    await Promise.race([moved, sleep(5000)]);
    cmd(`effect give ${name} instant_health 1 10`);
    cmd(`effect give ${name} saturation 1 10`);
    await sleep(2500);
    // Wear the armour, as the run's bot would be.
    for (const piece of ['iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots']) {
      const it = bot.inventory.items().find((i) => i.name === piece);
      if (it) await bot.equip(it, piece === 'iron_helmet' ? 'head' : piece === 'iron_chestplate' ? 'torso' : piece === 'iron_leggings' ? 'legs' : 'feet').catch(() => {});
    }
    if (c.damage) {
      cmd(`effect clear ${name}`);
      cmd(`damage ${name} ${c.damage} minecraft:generic`);
      await sleep(800);
    }
    const spots = [[C + 8, C], [C, C + 8]];
    for (let i = 0; i < c.count; i++) cmd(`summon enderman ${spots[i]![0]! + 0.5} ${F + 1} ${spots[i]![1]! + 0.5}`);
    await sleep(1500);
    const h0 = bot.health;
    const d0 = deaths;
    const lines: string[] = [];
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: new AbortController().signal,
      deadline: Date.now() + 75_000,
      log: (...args: unknown[]) => {
        const m = args.map(String).join(' ');
        lines.push(m);
        log.info(`  ${m}`);
      },
    };
    let result: string;
    try {
      result = String(await hunt.run(ctx, c.count));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    const pitKills = lines.filter((l) => /Killed enderman from a nook/.test(l)).length;
    const alive = deaths === d0 && bot.health > 0;
    const left = Object.values(bot.entities).filter((e) => e.name === 'enderman' && e.position.distanceTo(bot.entity.position) < 24).length;
    // Two at once: survive with at least one killed (the other may teleport off for good).
    const ok = alive && pitKills >= 1 && h0 - bot.health <= (c.count === 1 ? 4 : 8);
    const detail = `${result} | pit kills ${pitKills}/${c.count}, endermen left ${left}, health ${h0.toFixed(1)} → ${bot.health.toFixed(1)}${alive ? '' : ', DIED'}`;
    log.info(`${ok ? 'PASS' : 'FAIL'} ${c.name}: ${detail}`);
    results.push({ name: c.name, ok, detail });
    if (!alive) await Promise.race([once(bot as unknown as NodeJS.EventEmitter, 'spawn'), sleep(8000)]);
  }
  cmd(`kill @e[type=!player,x=${C},y=${F},z=${C},distance=..30]`);
  cmd(`forceload remove ${C - 16} ${C - 16} ${C + 16} ${C + 16}`);
  bot.quit();
  console.table(results);
  const failed = results.filter((r) => !r.ok).length;
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
