// Casting obsidian at the edge of a lava lake, against a real server, no LLM (recording 63): the bot
// filled its bucket from a source at the lake's edge, and the empty cell, rock on its far sides, was
// the nearest place to stand for a mould. It dropped into it, and the lake beside it ran back in:
// dead in five seconds, with its diamond pickaxe and all its gear.
//
//   npm run test:lava-mould -- [--server-cmd server/cmd.txt]
//
// The blocks round recording 63's death (fixtures/lava-lake63.json, from the world as saved just
// after it, with the two sources it had scooped put back) in a shell of deepslate at x/z 7600. The
// bot starts where its last turn began, by the lake on the deepslate a block above it, and casts one
// obsidian: once with a bucket of lava already in hand (straight to the mould), once with only
// empty buckets (lava first); and once from the moment recording 63's bot burned, standing on its
// cobblestone a block up by the lake, the source at the lake's edge just scooped into its bucket.
// It must never be in lava. Each trial is stopped at the first touch.

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { countItem } from '../../src/bot/inventory.js';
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
const fix = JSON.parse(fs.readFileSync(new URL('./fixtures/lava-lake63.json', import.meta.url), 'utf8')) as {
  origin: [number, number, number];
  palette: Record<string, string>;
  layers: string[][];
};
const [ox, oy, oz] = fix.origin;
const X0 = 7600, Z0 = 7600, Y0 = oy; // the same height: deepslate round it, as there
const sx = fix.layers[0]![0]!.length, sy = fix.layers.length, sz = fix.layers[0]!.length;
/** Where a block of recording 63's world is put here. */
const here = (wx: number, wy: number, wz: number) => new Vec3(X0 + wx - ox, Y0 + wy - oy, Z0 + wz - oz);
const START = here(-5599472, -54, -6200162); // the cell recording 63's last turn began in
const COBBLE = here(-5599472, -54, -6200163); // the block it stood on at the end, a block up by the lake
const SCOOPED = here(-5599473, -55, -6200163); // the source at the lake's edge it fell into
type Trial = { label: string; items: ReadonlyArray<readonly [string, number]>; start: Vec3; before?: string[] };
const TRIALS: Trial[] = [
  { label: 'a bucket of lava in hand', items: [['lava_bucket', 1], ['water_bucket', 1]], start: START },
  { label: 'empty buckets (lava first)', items: [['bucket', 1], ['water_bucket', 1]], start: START },
  // The moment recording 63's bot burned: on its cobblestone, the source beside the lake just
  // scooped into its bucket (the cell empty, a source beside it, the lava about to run back).
  {
    label: 'just after filling the bucket at the lake\'s edge',
    items: [['lava_bucket', 1], ['water_bucket', 1]],
    start: COBBLE.offset(0, 1, 0),
    before: [`setblock ${COBBLE.x} ${COBBLE.y} ${COBBLE.z} cobblestone`],
  },
];

function build() {
  cmd(`fill ${X0 - 3} ${Y0 - 3} ${Z0 - 3} ${X0 + sx + 2} ${Y0 + sy + 3} ${Z0 + sz + 2} deepslate`);
  // Row by row, runs of one block as one fill; lava last, so nothing flows while it is built.
  for (const pass of ['solid', 'lava']) {
    for (let y = 0; y < sy; y++) {
      for (let z = 0; z < sz; z++) {
        const row = fix.layers[y]![z]!;
        for (let x = 0; x < sx; ) {
          let e = x;
          while (e + 1 < sx && row[e + 1] === row[x]) e++;
          const block = fix.palette[row[x]!]!;
          if ((pass === 'lava') === block.startsWith('lava') && block !== 'deepslate[axis=y]') {
            cmd(`fill ${X0 + x} ${Y0 + y} ${Z0 + z} ${X0 + e} ${Y0 + y} ${Z0 + z} ${block}`);
          }
          x = e + 1;
        }
      }
    }
  }
  cmd(`kill @e[type=item,x=${X0 + 8},y=${Y0 + 4},z=${Z0 + 8},distance=..30]`);
}

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Lava${Math.random().toString(16).slice(2, 7)}` });
  const { bot, mcData } = await createAgentBot(config);
  const name = bot.username;
  cmd(`forceload add ${X0 - 8} ${Z0 - 8} ${X0 + sx + 8} ${Z0 + sz + 8}`);
  cmd('time set day');
  cmd('gamerule spawn_mobs false'); // a dark cave
  cmd(`gamemode survival ${name}`);
  const skill = new SkillRegistry().get('makeObsidian')!;
  const results: string[] = [];
  let ok = true;
  for (const { label, items, start, before } of TRIALS) {
    build();
    for (const c of before ?? []) cmd(c);
    await sleep(2500);
    const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
    cmd(`tp ${name} ${start.x + 0.45} ${start.y} ${start.z + 0.5} 90 30`);
    await Promise.race([moved, sleep(5000)]);
    cmd(`clear ${name}`);
    cmd(`effect clear ${name}`);
    cmd(`effect give ${name} saturation 3 10 true`);
    await sleep(500);
    for (const [item, n] of [['diamond_pickaxe', 1], ['cobbled_deepslate', 64], ['cooked_porkchop', 8], ...items] as const) cmd(`give ${name} ${item} ${n}`);
    await bot.waitForChunksToLoad();
    await sleep(2000);
    const lava = mcData.blocksByName.lava!.id;
    const sources = bot.findBlocks({ matching: lava, maxDistance: 24, count: 200 }).length;
    // The scoop itself, done here: the cell left empty at once, as the bucket left it.
    if (start !== START) {
      cmd(`setblock ${SCOOPED.x} ${SCOOPED.y} ${SCOOPED.z} air`);
      await sleep(150);
    }
    const ac = new AbortController();
    const ctx: SkillContext = { bot, mcData, signal: ac.signal, deadline: Date.now() + 60_000, log: (m) => log.info(`  ${m}`) };
    const trail: string[] = [];
    let burnt = '';
    let low = bot.health;
    const watch = setInterval(() => {
      const p = bot.entity.position;
      const c = `${Math.floor(p.x) - X0},${Math.floor(p.y) - Y0},${Math.floor(p.z) - Z0}`;
      if (trail.at(-1) !== c) trail.push(c);
      low = Math.min(low, bot.health);
      for (const dx of [-0.3, 0.3]) for (const dz of [-0.3, 0.3]) for (const dy of [0.1, 1.5]) {
        if (!burnt && bot.blockAt(p.offset(dx, dy, dz))?.name === 'lava') {
          burnt = `lava at ${c} (health ${bot.health.toFixed(0)})`;
          ac.abort(new Error('in lava'));
        }
      }
    }, 50);
    const t0 = Date.now();
    let result: string;
    try {
      result = String(await skill.run(ctx, 1));
    } catch (err) {
      result = `threw: ${(err as Error).message}`;
    }
    clearInterval(watch);
    if (burnt) {
      cmd(`tp ${name} ${START.x + 0.5} ${START.y + 6} ${START.z + 0.5}`);
      cmd(`effect give ${name} fire_resistance 10 0 true`);
      await sleep(1500);
    }
    const made = countItem(bot, 'obsidian');
    log.info(`  trail (x, y, z from x/z 7600, y ${Y0}): ${trail.slice(0, 50).join(' ')}`);
    const pass = sources >= 20 && !burnt;
    if (!pass) ok = false;
    results.push(`${pass ? 'PASS' : 'FAIL'} ${label}: ${result.slice(0, 160)} | ${made} obsidian, ${burnt || 'never in lava'}, lowest health ${low.toFixed(0)}, ${sources} lava sources, ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    log.info(results.at(-1)!);
  }
  log.info(`${ok ? 'PASS' : 'FAIL'} casting obsidian at recording 63's lava lake: ${results.length} trials, ${results.filter((r) => r.startsWith('PASS')).length} never in lava`);
  cmd(`clear ${name}`);
  cmd(`forceload remove ${X0 - 8} ${Z0 - 8} ${X0 + sx + 8} ${Z0 + sz + 8}`);
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
