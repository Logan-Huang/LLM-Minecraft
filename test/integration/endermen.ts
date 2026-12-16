// huntEndermen against a real server, no LLM: the bot stares an enderman down, digs a pit two deep
// and fights it from there, where it can't hit back.
//
//   npm run test:endermen -- [--server-cmd server/cmd.txt]
//
// Builds a netherrack room in the sky at x/z 6000 (21 x 21 inside, 4 high, roofed so that daylight
// doesn't make the endermen teleport about, lit so that nothing else spawns), puts the bot in the
// middle with a diamond pickaxe, an iron sword and iron armour, and summons endermen 8 blocks off.
// Two cases: one enderman at full health; two at 13 health (how the pearl run died: in the open,
// a second one joined, and it went from 13 to 0 in six seconds). A third, `stuck-below`: a room 49
// blocks long with a shaft walled in bedrock in its floor, 3 across and 12 deep, the bot on its rim
// and an enderman at its bottom turned on the bot by a stare (the bot looks it in the eyes first):
// the bot out of its reach and it out of the bot's, 11.5 blocks off, as 6 that a pearl bench bot gave
// up on were (within 13 blocks). Only one turned by a stare teleports towards the player it is after
// (one hurt in a player's name only walks). `--only <case,...>` runs some of them.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { SkillRegistry } from '../../src/skills/registry.js';
import { angry, stareAt } from '../../src/bot/gaze.js';
import type { SkillContext } from '../../src/skills/types.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, only: { type: 'string' } } });
const only = values.only ? new Set(values.only.split(',')) : undefined;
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

/** The long room and the walled shaft for `stuck-below`. */
function buildStuck(): void {
  cmd(`forceload add ${C - 32} ${C - 16} ${C + 32} ${C + 16}`);
  cmd(`fill ${C - 26} ${F - 13} ${C - 10} ${C + 26} ${F + 5} ${C + 10} netherrack`);
  cmd(`fill ${C - 24} ${F + 1} ${C - 4} ${C + 24} ${F + 4} ${C + 4} air`);
  cmd(`fill ${C - 24} ${F + 4} ${C - 4} ${C + 24} ${F + 4} ${C + 4} light[level=15]`);
  // Bedrock round the shaft, 6 blocks every way and 2 under it: no stair dug down beside it (jobs
  // 1360-1361's bots dug one through netherrack, and the enderman, stared at from 3 blocks, went).
  // Netherrack elsewhere, for the pits it fights from once the enderman is out (job 1366's bot, on
  // bedrock everywhere, tunnelled out through the wall into the world's own rock for one).
  cmd(`fill ${C} ${F - 13} ${C - 10} ${C + 14} ${F} ${C + 10} bedrock`);
  cmd(`fill ${C + 6} ${F - 11} ${C - 1} ${C + 8} ${F} ${C + 1} air`);
  cmd(`kill @e[type=!player,x=${C},y=${F},z=${C},distance=..40]`);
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
    { name: 'one-enderman', count: 1, damage: 0, stuck: false },
    { name: 'two-endermen-at-13', count: 2, damage: 7, stuck: false },
    { name: 'stuck-below', count: 1, damage: 0, stuck: true },
  ]) {
    if (only && !only.has(c.name)) continue;
    if (c.stuck) {
      buildStuck();
      // What an enderman left from a run before dropped when killed above (job 1366's third new run
      // picked up such a pearl and its hunt, for one, was over).
      await sleep(1000);
      cmd(`kill @e[type=item,x=${C},y=${F},z=${C},distance=..48]`);
    } else build();
    cmd(`clear ${name}`);
    for (const item of ['diamond_pickaxe', 'iron_sword', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots', 'cooked_beef 16']) cmd(`give ${name} ${item}`);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    // For stuck, on the very lip of the shaft (its box a tenth out over it): from further back the
    // rim is in the line from its eyes to the enderman's, and a stare needs a clear line.
    cmd(`tp ${name} ${C + (c.stuck ? 5.8 : 0.5)} ${F + 1} ${C + 0.5}`);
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
    let stared = false;
    if (c.stuck) {
      cmd(`summon enderman ${C + 8.5} ${F - 11} ${C + 0.5}`);
      // The one put down in the shaft, not one of the world's own (job 1364's first find was one 75 blocks off in a cave).
      const spot = new Vec3(C + 8.5, F - 11, C + 0.5);
      const find = () => Object.values(bot.entities).find((x) => x.name === 'enderman' && x.position.distanceTo(spot) < 3);
      for (let i = 0; i < 50 && !find(); i++) await sleep(100);
      await sleep(1000);
      // Looked in the eyes from the rim for up to 8 s, then away: angry at the bot.
      const e = find();
      for (let i = 0; e && i < 80 && !angry(bot, e); i++) {
        await stareAt(bot, e);
        await sleep(100);
      }
      stared = Boolean(e && angry(bot, e));
      log.info(`stuck-below: enderman ${e ? `#${e.id} at ${e.position.floored()}` : 'not seen'}, ${stared ? 'angry' : 'calm'} after the stare`);
      await bot.look(Math.PI / 2, 0, true);
    } else for (let i = 0; i < c.count; i++) cmd(`summon enderman ${spots[i]![0]! + 0.5} ${F + 1} ${spots[i]![1]! + 0.5}`);
    await sleep(1500);
    const h0 = bot.health;
    const d0 = deaths;
    const lines: string[] = [];
    const ctx: SkillContext = {
      bot,
      mcData,
      signal: new AbortController().signal,
      deadline: Date.now() + (c.stuck ? 100_000 : 75_000),
      log: (...args: unknown[]) => {
        const m = args.map(String).join(' ');
        lines.push(m);
        log.info(`  ${m}`);
      },
    };
    let result: string;
    // For stuck: where the endermen and the bot are each second, and whether each is angry.
    const trace = c.stuck
      ? setInterval(() => {
          const me = bot.entity.position;
          const es = Object.values(bot.entities).filter((x) => x.name === 'enderman' && x.position.distanceTo(me) < 48);
          log.info(`  trace: bot ${me.floored()}; ${es.map((x) => `enderman #${x.id} ${x.position.floored()} ${x.position.distanceTo(me).toFixed(1)} off${angry(bot, x) ? ' angry' : ''}`).join(', ') || 'no enderman'}`);
        }, 1000)
      : undefined;
    try {
      result = String(await hunt.run(ctx, c.count));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    } finally {
      if (trace) clearInterval(trace);
    }
    const pitKills = lines.filter((l) => /Killed enderman from a nook/.test(l)).length;
    const kills = lines.filter((l) => /: Killed enderman/.test(l)).length;
    const alive = deaths === d0 && bot.health > 0;
    const left = Object.values(bot.entities).filter((e) => e.name === 'enderman' && e.position.distanceTo(bot.entity.position) < 24).length;
    // Two at once: survive with at least one killed (the other may teleport off for good).
    // Stuck below: killed at all (in a nook or not), alive.
    const ok = c.stuck ? alive && kills >= 1 : alive && pitKills >= 1 && h0 - bot.health <= (c.count === 1 ? 4 : 8);
    const drew = lines.filter((l) => /stepped back|could not step back/.test(l)).map((l) => l.replace(/^.*?; (stepped back|could not step back)/, '$1'));
    const detail = `${c.stuck ? `${stared ? 'turned on the bot by a stare' : 'NOT TURNED by the stare'} | ` : ''}${result} | pit kills ${pitKills}/${c.count}, kills ${kills}, endermen left ${left}, health ${h0.toFixed(1)} → ${bot.health.toFixed(1)}${alive ? '' : ', DIED'}${drew.length ? ` | ${drew.join(' / ')}` : ''}`;
    log.info(`${ok ? 'PASS' : 'FAIL'} ${c.name}: ${detail}`);
    results.push({ name: c.name, ok, detail });
    if (!alive) await Promise.race([once(bot as unknown as NodeJS.EventEmitter, 'spawn'), sleep(8000)]);
  }
  cmd(`kill @e[type=!player,x=${C},y=${F},z=${C},distance=..40]`);
  cmd(`forceload remove ${C - 16} ${C - 16} ${C + 16} ${C + 16}`);
  cmd(`forceload remove ${C - 32} ${C - 16} ${C + 32} ${C + 16}`);
  bot.quit();
  console.table(results);
  const failed = results.filter((r) => !r.ok).length;
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
