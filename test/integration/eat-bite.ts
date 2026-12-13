// Empty bites: does eating right after putting the food in hand go down? A bot on a test server, by
// day (Easy, so the food bar drops; resistance V against mobs), holding a sword, hungry (food 14 to
// 17), eats one piece of cooked mutton at a time and puts the sword back, as the eat reflex does, in
// rounds: the old way (equip, then one consume()) and the new way (equip, then eatHeld), with the
// mutton in the hotbar or in the main bag. Counts the bites that ended with nothing eaten. Recording
// 56 logged "food 17 → 17" then "17 → 20" two seconds later for seven of its twenty meals in the
// blaze walls.
// PASS if the new way never misses a meal. Needs a test server's console pipe.
//   npx tsx test/integration/eat-bite.ts --server-cmd server5/cmd.txt [--rounds 6]
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createAgentBot } from '../../src/bot/createBot.js';
import { eatHeld } from '../../src/bot/eating.js';
import { loadConfig } from '../../src/config.js';

const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    rounds: { type: 'string', default: '6' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const hooks = { sleep, wrap: <T>(p: Promise<T>) => p };

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Eat${Math.random().toString(16).slice(2, 7)}` });
  const { bot } = await createAgentBot(config);
  const name = bot.username;
  // Easy: in peaceful the food bar never drops. Resistance V takes all damage.
  cmd('difficulty easy');
  cmd('time set day');
  cmd(`gamemode survival ${name}`);
  cmd(`clear ${name}`);
  cmd(`effect give ${name} minecraft:resistance 900 4 true`);
  const carried = () => bot.inventory.items().reduce((n, i) => (i.name === 'cooked_mutton' ? n + i.count : n), 0);
  const tally: Record<string, { meals: number; missed: number; bites: number }> = {};
  const events: string[] = [];
  bot.on('heldItemChanged', (h) => void events.push(`held ${h?.name ?? 'nothing'}`));
  bot._client.on('entity_status', (p: { entityId: number; entityStatus: number }) => {
    if (p.entityId === bot.entity.id) events.push(`status ${p.entityStatus}`);
  });

  for (let r = 0; r < Number(values.rounds); r++) {
    for (const way of ['old', 'new'] as const) {
      for (const where of ['hotbar', 'bag'] as const) {
        const key = `${way}/${where}`;
        tally[key] ??= { meals: 0, missed: 0, bites: 0 };
        // A sword in hand (hotbar slot 0), the mutton in hotbar slot 3 or in the bag.
        cmd(`clear ${name}`);
        cmd(`item replace entity ${name} hotbar.0 with minecraft:diamond_sword`);
        cmd(`item replace entity ${name} ${where === 'hotbar' ? 'hotbar.3' : 'inventory.11'} with minecraft:cooked_mutton 16`);
        await sleep(600);
        bot.setQuickBarSlot(0);
        // Hungry: food 14 to 17.
        if (bot.food > 17) {
          cmd(`effect give ${name} minecraft:hunger 30 120 true`);
          for (let i = 0; i < 200 && bot.food > 14 + (r % 4); i++) await sleep(100);
          cmd(`effect clear ${name} minecraft:hunger`);
          await sleep(300);
        }
        const food = bot.inventory.items().find((i) => i.name === 'cooked_mutton');
        if (!food || bot.heldItem?.name !== 'diamond_sword') {
          console.log(`${key}: set-up failed (held ${bot.heldItem?.name}, mutton ${food ? 'yes' : 'no'})`);
          continue;
        }
        const food0 = bot.food;
        const count0 = carried();
        events.length = 0;
        const t0 = Date.now();
        await bot.equip(food, 'hand');
        let bites = 1;
        if (way === 'old') {
          await bot.consume().catch((e: Error) => events.push(`consume: ${e.message}`));
          for (let i = 0; i < 10 && bot.food === food0; i++) await sleep(50);
        } else {
          const consume = bot.consume.bind(bot);
          bites = 0;
          bot.consume = () => {
            bites++;
            return consume();
          };
          await eatHeld(bot, food, hooks).catch((e: Error) => events.push(`eatHeld: ${e.message}`));
          bot.consume = consume;
        }
        const ms = Date.now() - t0;
        const sword = bot.inventory.items().find((i) => i.name === 'diamond_sword');
        if (sword) await bot.equip(sword, 'hand');
        await sleep(700);
        const ate = carried() < count0;
        tally[key].meals++;
        tally[key].bites += bites;
        if (!ate) tally[key].missed++;
        console.log(`${key} round ${r + 1}: ${ate ? 'ate' : 'MISSED'} in ${ms} ms, ${bites} bite(s), food ${food0} → ${bot.food}, mutton ${count0} → ${carried()} [${events.join(', ')}]`);
      }
    }
  }
  for (const [k, t] of Object.entries(tally)) console.log(`${k}: ${t.meals - t.missed} of ${t.meals} meals went down, ${t.bites} bites`);
  const newMissed = (tally['new/hotbar']?.missed ?? 0) + (tally['new/bag']?.missed ?? 0);
  console.log(newMissed === 0 ? 'PASS: the new way missed no meal' : `FAIL: the new way missed ${newMissed} meal(s)`);
  bot.quit();
  await sleep(500);
  process.exit(newMissed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
