// Records a timelapse video of one agent run. The browser viewer runs with the chase camera
// (--follow), headless Chromium takes a picture of it every --interval seconds, an overlay shows
// the milestones, the current plan, the last action, health and real time, and ffmpeg joins the
// pictures (plus a title and an end card) into an mp4. The bot's inventory shows as a player sees
// it (scripts/timelapse-hud.js): the hotbar with hearts, food, armour, air and experience, and the
// inventory window with the player in its armour; --no-inventory leaves it out.
//
//   npm run timelapse -- [--until water_bucket] [--provider scripted|claude-agent-sdk]
//                        [--spread 1500 [--center "x z"] | --tp="x y z"] [--day] [--max-turns 80]
//                        [--interval 0.5] [--fps 60] [--size 1280x720] [--out data/timelapse.mp4]
//                        [--name Timelapse] [--skills-dir dir] [--keep-frames]
//                        [--from milestone --give "item n, item n"]   (one stage, for testing)
//                        [--no-inventory]
//
// Every run is a new player (empty inventory) with its own data folder. The default provider is the
// scripted stand-in (no Claude usage); --provider claude-agent-sdk records the real agent and plays
// on your subscription like `npm start`. With the scripted provider the learned skills go to a
// temporary folder unless --skills-dir is given; with Claude they go to SKILLS_DIR (./skills).
//
// Needs the server running (README, Testing) and, for --spread, --tp and --day, its console pipe
// (server/cmd.txt). Needs Playwright with Chromium (a project or global install) and ffmpeg.
// Speed: one picture per --interval seconds of real time, played at --fps: 0.5 s at 60 fps is ×30.
// Ctrl-C stops the run after the current step and still makes the video.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { parseArgs } from 'node:util';
import type { Bot } from 'mineflayer';
import type { Agent } from '../src/agent/loop.js';
import { runAgent } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { curriculumUntil, dimensionOf } from '../src/goals/curriculum.js';
import { log } from '../src/log/logger.js';
import { hudState, Textures } from '../src/viewer/hud.js';
import { viewerVersionFor } from '../src/viewer/index.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

const { values } = parseArgs({
  options: {
    until: { type: 'string', default: 'water_bucket' },
    provider: { type: 'string', default: 'scripted' },
    spread: { type: 'string' },
    center: { type: 'string', default: '0 0' },
    tp: { type: 'string' },
    day: { type: 'boolean', default: false },
    'max-turns': { type: 'string', default: '80' },
    interval: { type: 'string', default: '0.5' },
    fps: { type: 'string', default: '60' },
    size: { type: 'string', default: '1280x720' },
    out: { type: 'string' },
    name: { type: 'string' },
    'skills-dir': { type: 'string' },
    'server-cmd': { type: 'string', default: 'server/cmd.txt' },
    'viewer-port': { type: 'string', default: '3011' },
    'keep-frames': { type: 'boolean', default: false },
    from: { type: 'string' },
    give: { type: 'string' },
    inventory: { type: 'boolean', default: true },
  },
  allowNegative: true,
});

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const intervalMs = Math.round(Number(values.interval) * 1000);
const fps = Number(values.fps);
const [width, height] = values.size!.split('x').map(Number) as [number, number];
const speed = Math.round((intervalMs / 1000) * fps);
const out = path.resolve(values.out ?? `data/timelapse-${stamp}.mp4`);
const framesDir = path.resolve(`data/timelapse-${stamp}-frames`);
const cmdFile = path.resolve(values['server-cmd']!);
const scripted = values.provider === 'scripted';
const milestones = curriculumUntil(values.until);
const name = values.name ?? `Timelapse${Math.random().toString(16).slice(2, 6)}`;
if (!(intervalMs > 0 && fps > 0 && width > 0 && height > 0)) throw new Error('--interval, --fps and --size must be positive');
if ((values.spread || values.tp || values.day || values.give) && !fs.existsSync(cmdFile)) {
  console.error(`--spread, --tp and --day need the server console pipe at ${cmdFile} (see README, Testing).`);
  process.exit(2);
}

function loadPlaywright(): any {
  const tryRequire = (from: string) => {
    try {
      return createRequire(from)('playwright');
    } catch {
      return undefined;
    }
  };
  let pw = tryRequire(import.meta.url);
  if (!pw) {
    try {
      pw = tryRequire(path.join(execSync('npm root -g', { encoding: 'utf8' }).trim(), 'noop.js'));
    } catch {
      /* no npm */
    }
  }
  if (!pw) throw new Error('Playwright is not installed: npm i -D playwright && npx playwright install chromium');
  return pw;
}

function hasFfmpeg(): boolean {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

// ---------------------------------------------------------------------------------------------
// What the overlay shows, fed by the logger (plan, actions, reflexes) and the agent's progress.

interface Caption {
  kind: 'ok' | 'fail' | 'reflex';
  text: string;
}
const live = {
  thought: '',
  caption: undefined as Caption | undefined,
  turn: 0,
  toast: '',
  /** Real time (ms) until which the toast shows: two seconds of video. */
  toastUntil: 0,
};
function tap(key: 'llm' | 'act' | 'fail' | 'reflex' | 'goal' | 'turn', fn: (text: string) => void): void {
  const orig = log[key];
  log[key] = (...a: unknown[]) => {
    try {
      fn(stripAnsi(a.map((x) => (typeof x === 'string' ? x : String(x))).join(' ')));
    } catch {
      /* the overlay is best-effort */
    }
    orig(...a);
  };
}
tap('llm', (t) => {
  live.thought = t.replace(/\s{2}\[[^\]]*\]$/, '');
});
tap('act', (t) => {
  live.caption = { kind: 'ok', text: t };
});
tap('fail', (t) => {
  live.caption = { kind: 'fail', text: t };
});
tap('reflex', (t) => {
  live.caption = { kind: 'reflex', text: t };
});
tap('turn', (t) => {
  const m = /^#(\d+)/.exec(t);
  if (m) live.turn = Number(m[1]);
});
tap('goal', (t) => {
  const m = /^Milestone complete: (.*?) \(/.exec(t);
  if (m) {
    live.toast = `Milestone: ${m[1]}`;
    live.toastUntil = Date.now() + 2 * fps * intervalMs;
  }
});

// ---------------------------------------------------------------------------------------------
// The overlay drawn over the viewer page.

const CSS = `
#tl { position: fixed; inset: 0; pointer-events: none; font-family: Inter, 'DejaVu Sans', sans-serif; color: #f4f6f8; }
#tl .panel { position: absolute; background: rgba(12, 16, 22, 0.66); border-radius: 10px; padding: 10px 14px; }
#tl-left { top: 14px; left: 14px; width: 300px; }
#tl-left .head { font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: #9fb3c8; }
#tl-left .goal { font-size: 19px; font-weight: 700; margin: 2px 0 2px; }
#tl-left .sub { font-size: 13px; color: #d6dde5; margin-bottom: 8px; }
#tl-left ol { list-style: none; margin: 0; padding: 0; font-size: 13px; line-height: 19px; }
#tl-left li { color: #7d8b99; white-space: nowrap; }
#tl-left li.done { color: #8fd694; }
#tl-left li.aside { color: #e0b46c; }
#tl-left li.now { color: #ffffff; font-weight: 700; }
#tl-left li .m { display: inline-block; width: 18px; }
#tl-right { top: 14px; right: 14px; text-align: right; font-size: 14px; line-height: 21px; }
#tl-right .speed { font-size: 26px; font-weight: 800; line-height: 30px; }
#tl-right .mono { font-family: 'JetBrains Mono', monospace; font-size: 13px; color: #c9d3dc; }
#tl-right .hp { color: #ff8a8a; font-weight: 700; }
#tl-right .food { color: #f3c07b; font-weight: 700; }
#tl-bottom { left: 14px; right: 14px; bottom: 14px; font-size: 15px; line-height: 21px; }
#tl-bottom .row { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#tl-bottom .tag { display: inline-block; min-width: 58px; font-size: 11px; font-weight: 800; letter-spacing: 0.08em; color: #0c1016; border-radius: 4px; padding: 0 5px; margin-right: 8px; text-align: center; }
#tl-bottom .plan { background: #7cc8ff; }
#tl-bottom .ok { background: #8fd694; }
#tl-bottom .fail { background: #ff8a8a; }
#tl-bottom .reflex { background: #f3c07b; }
#tl-toast { left: 50%; top: 42%; transform: translate(-50%, -50%); font-size: 30px; font-weight: 800; padding: 14px 26px; background: rgba(30, 90, 50, 0.85); display: none; }
#tl-hud { position: fixed; left: 50%; bottom: 82px; transform: translateX(-50%); width: 480px; height: 100px; pointer-events: none; }
#tl-inv { position: fixed; right: 14px; top: 160px; width: 264px; height: 249px; pointer-events: none; }
#tl-mark { position: absolute; right: 16px; bottom: 82px; font-size: 12px; color: rgba(255,255,255,0.75); text-shadow: 0 1px 2px #000; }
`;

const OVERLAY_JS = `(() => {
  const root = document.createElement('div');
  root.id = 'tl';
  root.innerHTML = '<div id="tl-left" class="panel"></div><div id="tl-right" class="panel"></div>' +
    '<div id="tl-bottom" class="panel"><div class="row" id="tl-plan"></div><div class="row" id="tl-act"></div></div>' +
    '<div id="tl-toast" class="panel"></div><div id="tl-mark"></div>';
  document.body.appendChild(root);
  window.__tl = (s) => {
    document.getElementById('tl-left').innerHTML = s.left;
    document.getElementById('tl-right').innerHTML = s.right;
    document.getElementById('tl-plan').innerHTML = s.plan;
    document.getElementById('tl-act').innerHTML = s.act;
    const toast = document.getElementById('tl-toast');
    toast.style.display = s.toast ? 'block' : 'none';
    toast.textContent = s.toast;
    document.getElementById('tl-mark').textContent = s.mark;
    if (s.hud && window.__hud) window.__hud(s.hud);
  };
})();`;

// The viewer redraws on every animation frame, which on SwiftShader (WebGL on the CPU) keeps a core
// busy and slows the pictures down. Draw only when a picture is taken: requestAnimationFrame
// callbacks wait until window.__frame() runs them.
const ON_DEMAND_JS = `(() => {
  let pending = [];
  window.requestAnimationFrame = (cb) => { pending.push(cb); return pending.length; };
  window.cancelAnimationFrame = () => {};
  window.__frame = () => {
    const cbs = pending;
    pending = [];
    const t = performance.now();
    for (const cb of cbs) cb(t);
  };
})();`;

const planner = scripted ? 'Planner: scripted stand-in (no LLM calls)' : 'Planner: Claude via the Agent SDK';

// The page side of the inventory, and the texture version it loads its pictures from.
const HUD_JS = path.join(path.dirname(new URL(import.meta.url).pathname), 'timelapse-hud.js');
let hudVersion = '1.21.4';

// The textures the viewer draws the world with, for the inventory's pictures (found once the bot
// knows the server's version).
let textures: Textures | undefined;
let texturesFor: string | undefined;
function texturesOf(bot: Bot): Textures | undefined {
  if (!bot.version || texturesFor === bot.version) return textures;
  texturesFor = bot.version;
  hudVersion = viewerVersionFor(bot.version);
  textures = Textures.find(hudVersion);
  if (!textures) log.warn(`Timelapse: no textures for ${bot.version}; the inventory shows labels`);
  return textures;
}

function overlayState(agent: Agent, bot: Bot, startedAt: number) {
  const st = agent.progress;
  const i = Math.min(st.milestoneIndex, milestones.length);
  const now = milestones[i];
  // A milestone set aside (a bed with no sheep about) is behind the index but not done.
  const aside = new Set(st.setAside ?? []);
  const items = milestones
    .map((m, k) => {
      const behind = k < st.milestoneIndex;
      const cls = behind ? (aside.has(m.id) ? 'aside' : 'done') : k === st.milestoneIndex ? 'now' : '';
      const mark = behind ? (aside.has(m.id) ? '↷' : '✓') : k === st.milestoneIndex ? '▸' : '·';
      return `<li class="${cls}"><span class="m">${mark}</span>${esc(m.title)}${behind && aside.has(m.id) ? ' (set aside)' : ''}</li>`;
    })
    .join('');
  const left =
    `<div class="head">Milestone ${Math.min(i + 1, milestones.length)} of ${milestones.length}</div>` +
    `<div class="goal">${esc(now ? now.title : 'All done')}</div>` +
    `<div class="sub">${esc(clip(st.subgoal ? `Subgoal: ${st.subgoal}` : ' ', 60))}</div><ol>${items}</ol>`;
  const e = bot.entity;
  const pos = e ? `${Math.floor(e.position.x)} ${Math.floor(e.position.y)} ${Math.floor(e.position.z)}` : '';
  const right =
    `<div class="speed">×${speed}</div>` +
    `<div>real time <b>${clock(Date.now() - startedAt)}</b></div>` +
    `<div>turn <b>${live.turn}</b> · deaths <b>${st.stats.deaths}</b></div>` +
    `<div><span class="hp">♥ ${Math.round(bot.health ?? 0)}</span> &nbsp;<span class="food">food ${Math.round(bot.food ?? 0)}</span></div>` +
    `<div class="mono">${esc(pos)} · ${esc(dimensionOf(bot).replace('the_', ''))}</div>`;
  const plan = `<span class="tag plan">PLAN</span>${esc(clip(live.thought || 'Looking around…', 150))}`;
  const c = live.caption;
  const act = c ? `<span class="tag ${c.kind}">${c.kind === 'ok' ? 'DONE' : c.kind.toUpperCase()}</span>${esc(clip(c.text, 150))}` : '&nbsp;';
  const toast = Date.now() < live.toastUntil ? `✓ ${live.toast}` : '';
  const hud = values.inventory ? hudState(bot, texturesOf(bot)) : undefined;
  return { left, right, plan, act, toast, mark: planner, hud };
}

function cardHtml(body: string): string {
  return `<!DOCTYPE html><html><head><style>
    html, body { margin: 0; width: ${width}px; height: ${height}px; background: #0f1720; color: #eef2f6; font-family: Inter, 'DejaVu Sans', sans-serif; }
    .wrap { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: center; padding: 0 90px; }
    h1 { font-size: 52px; margin: 0 0 10px; letter-spacing: -0.01em; }
    h2 { font-size: 24px; font-weight: 500; margin: 0 0 30px; color: #9fb3c8; }
    p { font-size: 20px; margin: 6px 0; color: #d6dde5; }
    .small { font-size: 16px; color: #8ea0b2; }
    .cols { columns: 2; column-gap: 40px; font-size: 18px; line-height: 28px; margin-top: 18px; }
    .cols div { break-inside: avoid; }
    .t { font-family: 'JetBrains Mono', monospace; color: #8fd694; display: inline-block; width: 70px; }
    .no { color: #6f7f8f; }
  </style></head><body><div class="wrap">${body}</div></body></html>`;
}

// ---------------------------------------------------------------------------------------------
// Frame capture.

class Recorder {
  private browser: any;
  private page: any;
  private frame = 0;
  private stopped = false;
  private loopDone?: Promise<void>;
  private errors: string[] = [];
  /** Pictures that came too late for their slot, so the previous one was shown longer (a stutter). */
  repeated = 0;
  shots = 0;

  async open(): Promise<void> {
    const { chromium } = loadPlaywright();
    // SwiftShader renders WebGL on the CPU, so this works on machines without a GPU (and in CI).
    this.browser = await chromium.launch({
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
      // Playwright's own handlers close the browser on Ctrl-C and SIGTERM, and on Ctrl-C then exit
      // the process with 130: the run's graceful stop would lose the video. stop() closes it.
      handleSIGINT: false,
      handleSIGTERM: false,
      handleSIGHUP: false,
    });
    fs.mkdirSync(framesDir, { recursive: true });
  }

  private file(n: number): string {
    return path.join(framesDir, `${String(n).padStart(6, '0')}.jpg`);
  }

  /** Write `seconds` of video showing the given HTML card. */
  async card(html: string, seconds: number): Promise<void> {
    const page = await this.browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.setContent(html);
    await page.evaluate('document.fonts.ready');
    const buf: Buffer = await page.screenshot({ type: 'jpeg', quality: 90 });
    await page.close();
    this.hold(buf, Math.round(seconds * fps));
  }

  private hold(buf: Buffer, count: number): void {
    if (count <= 0) return;
    const first = this.file(++this.frame);
    fs.writeFileSync(first, buf);
    for (let k = 1; k < count; k++) fs.linkSync(first, this.file(++this.frame));
  }

  /** Open the viewer and wait for the world to appear (chunks are meshed in a web worker). */
  async attach(url: string, warmupMs: number): Promise<void> {
    this.page = await this.browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    this.page.on('pageerror', (e: unknown) => this.errors.push(String(e)));
    await this.page.addInitScript(ON_DEMAND_JS);
    await this.page.goto(url);
    await this.page.addStyleTag({ content: CSS });
    await this.page.addScriptTag({ content: OVERLAY_JS });
    if (values.inventory) {
      await this.page.evaluate(`window.__hudVersion = ${JSON.stringify(hudVersion)}`);
      await this.page.addScriptTag({ content: fs.readFileSync(HUD_JS, 'utf8') });
    }
    await sleep(warmupMs);
  }

  /** Take a picture every intervalMs until stop(); a late picture also fills the slots it missed. */
  start(state: () => object): void {
    const t0 = Date.now();
    let next = 0;
    this.loopDone = (async () => {
      while (!this.stopped) {
        const wait = t0 + next * intervalMs - Date.now();
        if (wait > 0) await sleep(wait);
        if (this.stopped) break;
        try {
          await this.page.evaluate(`window.__tl(${JSON.stringify(state())}); window.__frame();`);
          const buf: Buffer = await this.page.screenshot({ type: 'jpeg', quality: 82 });
          const slot = Math.floor((Date.now() - t0) / intervalMs);
          this.shots++;
          this.repeated += Math.max(0, slot - next);
          this.hold(buf, Math.max(1, slot - next + 1));
          next = Math.max(next + 1, slot + 1);
        } catch (err) {
          this.errors.push(String(err));
          next++;
        }
      }
    })();
  }

  async stop(holdSeconds = 1): Promise<void> {
    this.stopped = true;
    await this.loopDone;
    // Hold the last picture a moment before the end card.
    const last = this.file(this.frame);
    if (fs.existsSync(last)) this.hold(fs.readFileSync(last), Math.round(holdSeconds * fps));
    await this.page?.close();
  }

  get frames(): number {
    return this.frame;
  }

  get problems(): string[] {
    return this.errors;
  }

  async close(): Promise<void> {
    await this.browser?.close();
  }
}

async function teleport(bot: Bot, command: string): Promise<void> {
  const moved = once(bot as unknown as NodeJS.EventEmitter, 'forcedMove');
  fs.appendFileSync(cmdFile, `${command}\n`);
  await Promise.race([moved, sleep(15_000).then(() => Promise.reject(new Error('teleport timed out')))]);
  await bot.waitForChunksToLoad();
  await sleep(2000);
}

// ---------------------------------------------------------------------------------------------

async function main(): Promise<void> {
  if (!hasFfmpeg()) console.warn('ffmpeg not found: the frames will be kept and the encode command printed.');
  const dataDir = path.resolve(`data/timelapse-${stamp}-run`);
  // The camera's every step beside the frames (20 lines a second, about 11 MB an hour): which of its ways a shaky stretch came from.
  const cameraLog = path.resolve(`data/timelapse-${stamp}-camera.jsonl`);
  const env: NodeJS.ProcessEnv = { ...process.env, DATA_DIR: dataDir, MC_USERNAME: name, VIEWER_PORT: values['viewer-port'], VIEWER_CAMERA_LOG: cameraLog };
  if (values['skills-dir']) env.SKILLS_DIR = path.resolve(values['skills-dir']);
  else if (scripted) env.SKILLS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-agent-timelapse-skills-'));
  const argv = ['--provider', values.provider!, '--viewer', '--follow', '--steady-camera', '--fresh', '--max-turns', values['max-turns']!, '--until', values.until!];
  if (values.from) argv.push('--from', values.from);
  const config = loadConfig(argv, env);

  const rec = new Recorder();
  await rec.open();
  const until = milestones.at(-1)!;

  let botRef: Bot | undefined;
  let startedAt = 0;
  const result = await runAgent(config, {
    // Ctrl-C ends the run after the current step; the video is still made from what was recorded.
    handleSignals: true,
    onSpawn: async (bot) => {
      botRef = bot;
      if (values.day) fs.appendFileSync(cmdFile, 'time set day\n');
      if (values.tp) await teleport(bot, `tp ${bot.username} ${values.tp}`);
      else if (values.spread) {
        // spreadplayers refuses a spot with no dry ground in range (a river, a lake): widen it and try again.
        for (let spread = Number(values.spread), tries = 0; ; spread *= 4, tries++) {
          try {
            await teleport(bot, `spreadplayers ${values.center} 0 ${spread} false ${bot.username}`);
            break;
          } catch (err) {
            if (tries >= 2) throw err;
            console.warn(`No start within ${spread} blocks of ${values.center}; trying within ${spread * 4}`);
          }
        }
      }
      // The start is the world spawn, as for a new player in a new world: a death with no bed to
      // go back to respawns here, not thousands of blocks away where the server's spawn happens to be.
      if ((values.tp || values.spread) && /overworld/.test(String(bot.game.dimension))) {
        const at = bot.entity.position.floored();
        fs.appendFileSync(cmdFile, `setworldspawn ${at.x} ${at.y} ${at.z}\nspawnpoint ${bot.username} ${at.x} ${at.y} ${at.z}\n`);
      }
      for (const entry of (values.give ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
        const [item, n] = entry.split(/\s+/);
        fs.appendFileSync(cmdFile, `give ${bot.username} minecraft:${item} ${n ?? 1}\n`);
      }
      if (values.give) await sleep(1500);
      log.info(`${name} starting at ${bot.entity.position.floored()}`);
    },
    onStart: async (agent) => {
      await rec.card(
        cardHtml(
          `<h1>An LLM agent plays Minecraft</h1>` +
            (values.from
              ? `<h2>Timelapse of one stage: from ${esc(String(values.from).replace(/_/g, ' '))} → ${esc(until.title.toLowerCase())}${values.give ? ', starting with items given by command' : ''}</h2>`
              : `<h2>Timelapse of one run: new player, empty inventory → ${esc(until.title.toLowerCase())}</h2>`) +
            `<p>Minecraft ${esc(botRef!.version)} survival · Mineflayer bot · each turn: look, plan, write code, run it, check</p>` +
            `<p>${esc(planner)}</p>` +
            `<p class="small">Played ×${speed}: one picture every ${intervalMs / 1000} s of real time. Overlay: milestones, the current plan, the last action${values.inventory ? ', and the inventory as the player sees it' : ''}.</p>`,
        ),
        3.5,
      );
      texturesOf(botRef!);
      log.info('Timelapse: opening the viewer in headless Chromium...');
      await rec.attach(`http://localhost:${config.viewerPort}`, 20_000);
      startedAt = Date.now();
      rec.start(() => overlayState(agent, botRef!, startedAt));
      log.info(`Timelapse: recording, one picture every ${intervalMs / 1000} s`);
    },
    onEnd: async () => {
      await sleep(3000);
      await rec.stop(1);
    },
  });
  const realMs = Date.now() - startedAt;

  const st = result.progress;
  const done = new Map(st.completed.map((c) => [c.id, c]));
  const list = milestones
    .map((m) => {
      const c = done.get(m.id);
      return c
        ? `<div><span class="t">${clock(Date.parse(c.at) - startedAt)}</span>${esc(m.title)}</div>`
        : `<div class="no"><span class="t">  –  </span>${esc(m.title)}</div>`;
    })
    .join('');
  const reached = st.milestoneIndex >= milestones.length;
  await rec.card(
    cardHtml(
      `<h1>${reached ? `Done: ${esc(until.title.toLowerCase())}` : `Stopped at: ${esc((milestones[st.milestoneIndex] ?? until).title.toLowerCase())}`}</h1>` +
        `<h2>${milestones.filter((m) => done.has(m.id)).length} of ${milestones.length} milestones in ${clock(realMs)} of real time · ${result.outcome.turns} turns · ${st.stats.deaths} deaths</h2>` +
        `<div class="cols" style="columns: ${milestones.length > 6 ? 2 : 1}">${list}</div>` +
        `<p class="small" style="margin-top:26px">${esc(planner)} · times are real time since the start</p>`,
    ),
    4.5,
  );
  await rec.close();
  for (const p of rec.problems.slice(0, 5)) log.warn(`Timelapse: ${p}`);
  log.info(`Timelapse: ${rec.shots} pictures; ${rec.repeated} slot(s) repeated a picture because the next one came late`);

  const ffArgs = ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', path.join(framesDir, '%06d.jpg'), '-c:v', 'libx264', '-preset', 'medium', '-crf', '25', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out];
  if (!hasFfmpeg()) {
    console.log(`Frames are in ${framesDir}. Encode with:\nffmpeg ${ffArgs.join(' ')}`);
    return;
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  log.info(`Timelapse: encoding ${rec.frames} frames (${(rec.frames / fps).toFixed(1)} s of video)...`);
  execFileSync('ffmpeg', ffArgs, { stdio: 'inherit' });
  if (!values['keep-frames']) fs.rmSync(framesDir, { recursive: true, force: true });
  log.info(`Timelapse: ${out} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB). Run data: ${dataDir}`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
