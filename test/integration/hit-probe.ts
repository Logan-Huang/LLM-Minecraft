// How hard the bot's sword hits after what it did just before (the shield up, a dig with the
// pickaxe, a block placed), read from a pig's health: a fresh pig (10 health, no armour, no AI) is
// summoned 2 blocks in front of the bot for each trial. A full iron sword hit is 6, a critical one 9,
// a hit with the swing not charged at all 1.2. Needs a test server's console pipe.
//   npx tsx test/integration/hit-probe.ts --server-cmd server4/cmd.txt
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import type { Entity } from 'prismarine-entity';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { ShieldGuard } from '../../src/bot/combat.js';
import { loadConfig } from '../../src/config.js';
import { jumpHit, mobHealth } from '../../src/reflex/behaviours.js';

const { values } = parseArgs({ options: { 'server-cmd': { type: 'string', default: 'server/cmd.txt' }, mob: { type: 'string', default: 'pig' } } });
const MOB = values.mob!;
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const X = 9000, Y = 120, Z = 9000;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Probe${Math.random().toString(16).slice(2, 7)}` });
  const { bot } = await createAgentBot(config);
  const name = bot.username;
  cmd(`gamemode survival ${name}`);
  cmd(`forceload add ${X - 16} ${Z - 16} ${X + 16} ${Z + 16}`);
  cmd(`fill ${X - 6} ${Y - 1} ${Z - 6} ${X + 6} ${Y + 6} ${Z + 6} air`);
  cmd(`fill ${X - 6} ${Y - 1} ${Z - 6} ${X + 6} ${Y - 1} ${Z + 6} stone`);
  cmd(`fill ${X - 6} ${Y + 2} ${Z - 6} ${X + 6} ${Y + 2} ${Z + 6} stone`);
  // A pen for the pig, open towards the bot, so a hit doesn't knock it out of reach.
  cmd(`fill ${X - 1} ${Y} ${Z + 1} ${X + 1} ${Y + 1} ${Z + 3} glass`);
  cmd(`fill ${X} ${Y} ${Z + 1} ${X} ${Y + 1} ${Z + 2} air`);
  cmd(`clear ${name}`);
  for (const item of ['iron_sword', 'shield', 'iron_pickaxe', 'cobblestone 64']) cmd(`give ${name} ${item}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${X + 0.5} ${Y} ${Z - 0.5} 0 0`);
  await Promise.race([moved, sleep(8000)]);
  await bot.waitForChunksToLoad();
  cmd(`effect give ${name} saturation 1000 10`);
  await sleep(2000);
  const shieldItem = bot.inventory.items().find((i) => i.name === 'shield');
  if (shieldItem) await bot.equip(shieldItem, 'off-hand');
  const item = (n: string) => bot.inventory.items().find((i) => i.name === n)!;
  const shield = new ShieldGuard(bot);

  const seen = new Set<number>();
  const full = MOB === 'pig' ? 10 : 20;
  const pig = async (): Promise<Entity> => {
    cmd(`kill @e[type=${MOB},x=${X},y=${Y},z=${Z},distance=..10]`);
    await sleep(300);
    cmd(`summon ${MOB} ${X + 0.5} ${Y} ${Z + 2.5} {NoAI:1b,Silent:1b,Rotation:[180f,0f]}`);
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      // A fresh one at full health, not the one just killed (still listed, at 0, while it dies).
      const p = Object.values(bot.entities).find((e) => e.name === MOB && !seen.has(e.id) && e.position.distanceTo(new Vec3(X + 0.5, Y, Z + 2.5)) < 1.5);
      if (p && mobHealth(bot, p) === full) {
        seen.add(p.id);
        return p;
      }
    }
    throw new Error(`no ${MOB}`);
  };
  const hit = async (label: string, before: (p: Entity) => Promise<void>, jump = false): Promise<void> => {
    await bot.equip(item('iron_sword'), 'hand');
    const p = await pig();
    await sleep(1500);
    const was = mobHealth(bot, p) ?? 10;
    await before(p);
    await bot.lookAt(p.position.offset(0, 0.45, 0), true);
    if (jump) await jumpHit(bot, p);
    else bot.attack(p);
    await sleep(600);
    const now = p.isValid === false ? 0 : (mobHealth(bot, p) ?? was);
    console.log(`PROBE ${label.padEnd(52)} damage ${(was - now).toFixed(2)}`);
  };

  const digCell = new Vec3(X - 2, Y, Z);
  const dig = async () => {
    cmd(`setblock ${digCell.x} ${digCell.y} ${digCell.z} stone`);
    await sleep(300);
    await bot.equip(item('iron_pickaxe'), 'hand');
    await bot.dig(bot.blockAt(digCell)!, true);
    await bot.equip(item('iron_sword'), 'hand');
  };
  for (let round = 0; round < 2; round++) {
    await hit('sword held 1.5 s', async () => {});
    await hit('sword held 1.5 s, jump hit', async () => {}, true);
    await hit('shield up 1 s, lowered, hit at once', async (p) => {
      shield.raise(p);
      await sleep(1000);
      shield.lower();
    });
    await hit('shield up 1 s, lowered, hit 700 ms after', async (p) => {
      shield.raise(p);
      await sleep(1000);
      shield.lower();
      await sleep(700);
    });
    await hit('shield up 1 s, lowered, hit 1500 ms after', async (p) => {
      shield.raise(p);
      await sleep(1000);
      shield.lower();
      await sleep(1500);
    });
    await hit('pickaxe dig, sword, hit 700 ms after', async () => {
      await dig();
      await sleep(700);
    });
    await hit('pickaxe dig, sword, hit 1500 ms after', async () => {
      await dig();
      await sleep(1500);
    });
    await hit('pickaxe dig, sword, shield up 700 ms, lowered, hit', async (p) => {
      await dig();
      shield.raise(p);
      await sleep(700);
      shield.lower();
    });
    await hit('pickaxe dig, sword, shield 700 ms, lower, 200 ms, jump', async (p) => {
      await dig();
      shield.raise(p);
      await sleep(700);
      shield.lower();
      await sleep(200);
    }, true);
  }
  bot.quit();
  await sleep(500);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
