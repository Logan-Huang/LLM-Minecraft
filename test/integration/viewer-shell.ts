// The timelapse viewer's glass shell against a real server, no LLM. Recording 72's bot camped more
// than 5 minutes in walls it put up round itself by a nether fortress, and all that time the picture
// was the inside of a wall from its eyes. Now, once the follow camera has had the bot shut in for 3 s
// (rock over its head and on all 8 sides of its two cells), the viewer draws those walls as glass and
// the camera stands outside them; a window opened in them keeps the glass; once they come down, the
// viewer has the real blocks again.
//
//   npx tsx test/integration/viewer-shell.ts [--server-cmd server/cmd.txt] [--port 3125] [--shot shell.png]
//
// The bot stands on a stone platform in the sky (x/z 7400, y 180), daytime, no mobs; cobblestone is
// put round its two cells and over its head. The check connects to the viewer as the timelapse's page
// does (socket.io) and reads the block updates sent to it, and the camera's own place from its
// position events. With --shot, a headless browser draws the viewer's page while the bot is walled
// in and saves the picture.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { parseArgs } from 'node:util';
import { once } from 'node:events';
import { Vec3 } from 'vec3';
import { createAgentBot } from '../../src/bot/createBot.js';
import { loadConfig } from '../../src/config.js';
import { log } from '../../src/log/logger.js';
import { startViewer } from '../../src/viewer/index.js';

const require = createRequire(import.meta.url);
const { values } = parseArgs({
  options: {
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    port: { type: 'string', default: '3125' },
    shot: { type: 'string' },
  },
});
const cmdFile = path.resolve(values['server-cmd']!);
if (!fs.existsSync(cmdFile)) {
  console.error(`Needs the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}
const cmd = (c: string) => fs.appendFileSync(cmdFile, `${c}\n`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const C = 7400, TOP = 180, R = 6;
const PORT = Number(values.port) || 3125;

async function main() {
  const config = loadConfig([], { ...process.env, MC_USERNAME: `Shell${Math.random().toString(16).slice(2, 7)}` });
  const { bot } = await createAgentBot(config);
  const name = bot.username;
  cmd('gamerule spawn_mobs false');
  cmd('gamerule advance_time false');
  cmd('time set 1000');
  cmd(`forceload add ${C - R} ${C - R} ${C + R} ${C + R}`);
  cmd(`kill @e[type=!player,x=${C},y=${TOP},z=${C},distance=..30]`);
  cmd(`fill ${C - R} ${TOP} ${C - R} ${C + R} ${TOP} ${C + R} stone`);
  cmd(`fill ${C - R} ${TOP + 1} ${C - R} ${C + R} ${TOP + 6} ${C + R} air`);
  cmd(`gamemode survival ${name}`);
  cmd(`effect clear ${name}`);
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  cmd(`tp ${name} ${C + 0.5} ${TOP + 1} ${C + 0.5}`);
  await Promise.race([moved, sleep(10_000)]);
  await bot.waitForChunksToLoad();
  await sleep(2000);

  const viewer = await startViewer(bot, { port: PORT, camera: 'follow', steady: true });
  const { io } = require('socket.io-client');
  const sock = io(viewer.url, { path: '/socket.io', transports: ['websocket'] });
  let version = '';
  const last = new Map<string, number>();
  let eye: Vec3 | undefined;
  sock.on('version', (v: string) => (version = v));
  sock.on('blockUpdate', (u: { pos: { x: number; y: number; z: number }; stateId: number }) => last.set(`${u.pos.x},${u.pos.y},${u.pos.z}`, u.stateId));
  // The camera's own position events carry a pitch; the bot's (for its model) a yaw only.
  sock.on('position', (p: { pos: { x: number; y: number; z: number }; pitch?: number }) => {
    if (p.pitch !== undefined) eye = new Vec3(p.pos.x, p.pos.y + 1.6, p.pos.z);
  });
  await once(sock, 'connect');
  await sleep(2000);
  const mc = require('minecraft-data')(version);
  const glass: number = mc.blocksByName.glass.defaultState;
  const cobble: number = mc.blocksByName.cobblestone.defaultState;
  const head = new Vec3(C + 0.5, TOP + 2.2, C + 0.5);

  // The walls: the 4 sides of the bot's two cells and the cell over its head.
  const walls: Vec3[] = [new Vec3(C, TOP + 3, C)];
  for (const y of [TOP + 1, TOP + 2]) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) walls.push(new Vec3(C + dx, y, C + dz));
  const key = (v: Vec3) => `${v.x},${v.y},${v.z}`;
  const states = () => walls.map((w) => last.get(key(w)));
  for (const w of walls) cmd(`setblock ${w.x} ${w.y} ${w.z} cobblestone`);
  await sleep(6000);
  const shut = states();
  const shutEye = eye;
  if (values.shot) {
    const { chromium } = require('playwright');
    const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
    const page = await browser.newPage({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 1 });
    await page.goto(viewer.url);
    await sleep(15_000);
    await page.screenshot({ path: path.resolve(values.shot) });
    await browser.close();
    log.info(`picture saved to ${path.resolve(values.shot)}`);
  }
  // A window at head height, as the reflexes open one to strike a mob through.
  const win = walls[2]!;
  cmd(`setblock ${win.x} ${win.y} ${win.z} air`);
  await sleep(4000);
  const window = states();
  cmd(`setblock ${win.x} ${win.y} ${win.z} cobblestone`);
  await sleep(1000);
  // The walls come down.
  for (const w of walls) cmd(`setblock ${w.x} ${w.y} ${w.z} air`);
  await sleep(4000);
  const open = states();

  const okShut = shut.every((s) => s === glass);
  const okEye = Boolean(shutEye && shutEye.distanceTo(head) > 2.5);
  const okWindow = window.every((s, i) => (walls[i] === win ? s === 0 : s === glass));
  const okOpen = open.every((s) => s === 0);
  const ok = okShut && okEye && okWindow && okOpen;
  const show = (a: Array<number | undefined>) => a.map((s) => (s === glass ? 'glass' : s === cobble ? 'cobble' : s === 0 ? 'air' : String(s))).join(' ');
  log.info(`${ok ? 'PASS' : 'FAIL'} viewer shell: walled in → ${show(shut)} (${okShut ? 'all glass' : 'not all glass'}); camera ${shutEye ? shutEye.distanceTo(head).toFixed(1) : '?'} blocks from the bot's head (${okEye ? 'outside' : 'not outside'}); window open → ${show(window)} (${okWindow ? 'kept' : 'not kept'}); walls down → ${show(open)} (${okOpen ? 'real blocks' : 'not real'})`);
  sock.close();
  await viewer.close();
  cmd(`fill ${C - R} ${TOP} ${C - R} ${C + R} ${TOP + 6} ${C + R} air`);
  cmd(`forceload remove ${C - R} ${C - R} ${C + R} ${C + R}`);
  cmd('gamerule spawn_mobs true');
  cmd('gamerule advance_time true');
  bot.quit();
  setTimeout(() => process.exit(ok ? 0 : 1), 300);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
