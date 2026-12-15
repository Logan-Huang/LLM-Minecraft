// The follow camera over the recorded bench scenes (scripts/bench), drawn in the real viewer as the
// timelapse draws it, two pictures a second, and the pictures measured as the recordings are: each
// picture made grey and 192 by 108, the slide across from one picture to the next found by phase
// correlation, and a reversal counted where two slides in a row of 3 pixels or more go opposite ways.
// camera-bench.ts measures the camera's own moves; this measures what the pictures show, the trunks
// and leaves going past the lens included. No server: the scene's blocks are served to the viewer
// straight from memory.
//   npx tsx scripts/camera-pictures.ts [checkout ...]          (each checkout's camera; default this one)
//   SCENES=wood58,wood64 npx tsx scripts/camera-pictures.ts    (only those scenes; default the woods)
//   SAVE=/some/dir npx tsx scripts/camera-pictures.ts          (keep the pictures, as JPEGs)
//   MARKS=1 npx tsx scripts/camera-pictures.ts                 (when each reversal is, and by what cause)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const checkouts = (process.argv.length > 2 ? process.argv.slice(2) : [root]).map((p) => resolve(p));
const require = createRequire(`${root}/package.json`);
const VERSION = '1.21.4';
const mcData = require('minecraft-data')(VERSION);
const World = require('prismarine-world')(VERSION);
const Chunk = require('prismarine-chunk')(VERSION);
const pvRequire = createRequire(require.resolve('prismarine-viewer/package.json'));
const { patchedViewerScript } = await import(`${root}/src/viewer/index.ts`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WOODS = ['wood52', 'wood53', 'wood58', 'wood59', 'wood60', 'wood62', 'wood64', 'jungle66', 'wood69'];
const names = process.env.SCENES ? process.env.SCENES.split(',') : WOODS;
const W = 192, H = 108;

/** A scene's blocks as a prismarine world, moved so the middle of its box is near 0, 0 (as camera-bench.ts does). */
async function loadScene(name: string) {
  const d = JSON.parse(gunzipSync(fs.readFileSync(`${root}/scripts/bench/${name}.json.gz`)).toString());
  const [x0, y0, z0, x1, y1, z1] = d.box as number[];
  const ox = Math.floor((x0! + x1!) / 2), oz = Math.floor((z0! + z1!) / 2);
  const ny = y1! - y0! + 1, nz = z1! - z0! + 1;
  const ids: number[] = d.palette.map((n: string) => mcData.blocksByName[n]?.defaultState ?? 0);
  const cells = new Uint16Array((x1! - x0! + 1) * ny * nz);
  let at = 0;
  for (let i = 0; i < d.runs.length; i += 2) cells.fill(ids[d.runs[i]]!, at, (at += d.runs[i + 1]));
  const half = Math.max(x1! - x0!, z1! - z0!) / 2;
  const chunks = Math.ceil(half / 16) + 1;
  const world = new World(null);
  for (let cx = -chunks; cx <= chunks; cx++) for (let cz = -chunks; cz <= chunks; cz++) await world.setColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
  for (let ix = 0; ix <= x1! - x0!; ix++) for (let iy = 0; iy < ny; iy++) for (let iz = 0; iz < nz; iz++) {
    const st = cells[(ix * ny + iy) * nz + iz]!;
    if (st) await world.setBlockStateId(new Vec3(ix + x0! - ox, iy + y0!, iz + z0! - oz), st);
  }
  const nether = d.palette.some((n: string) => /netherrack|basalt|nether_bricks/.test(n));
  const pathPts: Vec3[] = d.path.map(([x, y, z]: number[]) => new Vec3(x! - ox, y!, z! - oz));
  return { world, chunks, nether, path: pathPts };
}

// The slide across between two pictures: the peak of their phase correlation (as revfull.py, with
// a Hann window), by a plain discrete Fourier transform (192 by 108 is small).
const hannX = Float64Array.from({ length: W }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (W - 1)));
const hannY = Float64Array.from({ length: H }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (H - 1)));
const tw = (n: number) => ({ c: Float64Array.from({ length: n }, (_, k) => Math.cos((2 * Math.PI * k) / n)), s: Float64Array.from({ length: n }, (_, k) => Math.sin((2 * Math.PI * k) / n)) });
const TX = tw(W), TY = tw(H);
function dft2(re: Float64Array, im: Float64Array, inverse: boolean): [Float64Array, Float64Array] {
  const sg = inverse ? 1 : -1;
  const r1 = new Float64Array(W * H), i1 = new Float64Array(W * H);
  for (let y = 0; y < H; y++) for (let k = 0; k < W; k++) {
    let sr = 0, si = 0;
    for (let x = 0; x < W; x++) {
      const j = (k * x) % W, c = TX.c[j]!, s = sg * TX.s[j]!, a = re[y * W + x]!, b = im[y * W + x]!;
      sr += a * c - b * s; si += a * s + b * c;
    }
    r1[y * W + k] = sr; i1[y * W + k] = si;
  }
  const r2 = new Float64Array(W * H), i2 = new Float64Array(W * H);
  for (let k = 0; k < W; k++) for (let l = 0; l < H; l++) {
    let sr = 0, si = 0;
    for (let y = 0; y < H; y++) {
      const j = (l * y) % H, c = TY.c[j]!, s = sg * TY.s[j]!, a = r1[y * W + k]!, b = i1[y * W + k]!;
      sr += a * c - b * s; si += a * s + b * c;
    }
    r2[l * W + k] = sr; i2[l * W + k] = si;
  }
  return [r2, i2];
}
function spectrum(grey: number[]): [Float64Array, Float64Array] {
  let mean = 0;
  for (const v of grey) mean += v;
  mean /= grey.length;
  const re = new Float64Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) re[y * W + x] = (grey[y * W + x]! - mean) * hannX[x]! * hannY[y]!;
  return dft2(re, new Float64Array(W * H), false);
}
function slide(a: [Float64Array, Float64Array], b: [Float64Array, Float64Array]): number {
  const re = new Float64Array(W * H), im = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) {
    // a * conj(b), normalised
    const r = a[0][i]! * b[0][i]! + a[1][i]! * b[1][i]!, m = a[1][i]! * b[0][i]! - a[0][i]! * b[1][i]!;
    const n = Math.hypot(r, m) + 1e-6;
    re[i] = r / n; im[i] = m / n;
  }
  const [cr] = dft2(re, im, true);
  let best = -Infinity, bx = 0;
  for (let i = 0; i < W * H; i++) if (cr[i]! > best) { best = cr[i]!; bx = i % W; }
  return bx > W / 2 ? bx - W : bx;
}
// The nearest block drawn in the picture: rays over the middle of the view (5 by 3), first non-air cell.
const nearest = (w: any, r: { eye: Vec3; yaw: number; pitch: number }) => {
  const fwd = new Vec3(-Math.sin(r.yaw) * Math.cos(r.pitch), Math.sin(r.pitch), -Math.cos(r.yaw) * Math.cos(r.pitch));
  const right = new Vec3(Math.cos(r.yaw), 0, -Math.sin(r.yaw));
  const up = right.cross(fwd).scaled(-1);
  let best = 99;
  for (const sx of [-0.9, -0.45, 0, 0.45, 0.9]) for (const sy of [-0.6, 0, 0.6]) {
    const d = fwd.plus(right.scaled(sx)).plus(up.scaled(sy * 0.6)); const dir = d.scaled(1 / d.norm());
    for (let t = 0.1; t < best && t < 6; t += 0.05) { const b = w.getBlock(r.eye.plus(dir.scaled(t)).floored()); if (b && /_(?:log|leaves|wood|stem)$/.test(b.name)) { best = Math.min(best, t * dir.dot(fwd)); break; } }
  }
  return best;
};
const reversalsOf = (dx: number[]) => {
  const at: number[] = [];
  for (let i = 0; i + 1 < dx.length; i++) if (Math.sign(dx[i + 1]!) * Math.sign(dx[i]!) < 0 && Math.abs(dx[i + 1]!) >= 3 && Math.abs(dx[i]!) >= 3) at.push(i + 1);
  return at;
};

const { chromium } = require('playwright');
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const express = pvRequire('express');
const { Server } = pvRequire('socket.io');
const { setupRoutes } = pvRequire('./lib/common');
const { WorldView } = pvRequire('./viewer/lib/worldView');
const pub = path.join(path.dirname(pvRequire.resolve('./package.json')), 'public');
const ON_DEMAND = `(() => { let pending = []; window.requestAnimationFrame = (cb) => { pending.push(cb); return pending.length; }; window.cancelAnimationFrame = () => {}; window.__frame = () => { const cbs = pending; pending = []; const t = performance.now(); for (const cb of cbs) cb(t); }; })();`;
// Draw, then shrink the viewer's canvas to 192 by 108 grey in the same task (the WebGL picture is
// gone once the page composites).
const GRAB = `(() => { window.__frame(); const c = document.querySelector('canvas'); const s = document.createElement('canvas'); s.width = ${W}; s.height = ${H}; const x = s.getContext('2d'); x.drawImage(c, 0, 0, ${W}, ${H}); const d = x.getImageData(0, 0, ${W}, ${H}).data; const g = new Array(${W * H}); for (let i = 0; i < ${W * H}; i++) g[i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2]; return g; })()`;

const totals = checkouts.map(() => ({ pairs: 0, rev: 0, big: 0, sum: 0 }));
let port = 3121;
for (const name of names) {
  const sc = await loadScene(name);
  const app = express();
  for (const file of ['index.js', 'worker.js'] as const) {
    const { text, ok } = patchedViewerScript(file, fs.readFileSync(path.join(pub, file), 'utf8'));
    // Count the position events the page has taken, so a picture is drawn only once the camera is there.
    const hook = 'o.on("position",(({pos:t,addMesh:i,yaw:r,pitch:o})=>{';
    if (!ok || (file === 'index.js' && !text.includes(hook))) throw new Error(`viewer patch failed for ${file}`);
    // And the meshes the worker has sent back, to wait for the world to be drawn whole.
    const geo = 'e.onmessage=({data:t})=>{if("geometry"===t.type){';
    if (file === 'index.js' && !text.includes(geo)) throw new Error('viewer patch failed for index.js (geometry)');
    const served = file === 'index.js' ? text.replace(hook, `${hook}window.__pos=(window.__pos||0)+1;`).replace(geo, `${geo}window.__geo=(window.__geo||0)+1;`) : text;
    app.get(`/${file}`, (_q: unknown, res: any) => res.type('application/javascript').send(served));
  }
  setupRoutes(app, '');
  const server = http.createServer(app);
  const io = new Server(server, { path: '/socket.io' });
  let sock: any;
  const connected = new Promise<void>((done) => io.on('connection', (s: any) => {
    sock = s;
    s.emit('version', VERSION);
    s.emit('sky', sc.nether ? 0x330808 : 0xadd8e6);
    const mid = new Vec3(0, sc.path[0]!.y, 0);
    const wv = new WorldView(sc.world, sc.chunks, mid, s);
    void wv.init(mid);
    s.emit('position', { pos: { x: 0, y: Math.max(sc.path[0]!.y, 1), z: 0 } });
    done();
  }));
  const p = port++;
  await new Promise<void>((r) => server.listen(p, () => r()));
  const page = await browser.newPage({ viewport: { width: 640, height: 360 }, deviceScaleFactor: 1 });
  await page.addInitScript(ON_DEMAND);
  await page.goto(`http://localhost:${p}`);
  await connected;
  // Chunks are meshed in a web worker: wait until no mesh has come back for 5 s (up to 3 minutes).
  let meshes = -1, quiet = 0;
  for (let k = 0; k < 450 && quiet < 12; k++) {
    await page.evaluate('window.__frame && window.__frame()');
    await sleep(400);
    const m: number = await page.evaluate('window.__geo || 0');
    quiet = m === meshes && m > 0 ? quiet + 1 : 0;
    meshes = m;
  }
  const line: string[] = [];
  for (const [ci, src] of checkouts.entries()) {
    const { FollowCamera, STEADY_CAMERA, ShellPainter } = await import(`${src}/src/viewer/index.ts`);
    const entity = { position: sc.path[0]!.clone(), yaw: 0, pitch: 0 };
    const cam = new FollowCamera({ entity, world: sc.world.sync } as unknown as Bot, STEADY_CAMERA);
    // A checkout whose camera has a shell (walls drawn as glass): painted in the page as startViewer does.
    const painter = ShellPainter && typeof cam.shellCells === 'function'
      ? new ShellPainter((pos: Vec3, stateId: number) => sock.emit('blockUpdate', { pos, stateId }), mcData.blocksByName.glass.defaultState, (pos: Vec3) => sc.world.sync.getBlock(pos)?.stateId ?? 0)
      : undefined;
    let painted = -1;
    for (let i = 0; i < 60; i++) cam.step(0.05);
    let sent: number = await page.evaluate('window.__pos || 0');
    const specs: Array<[Float64Array, Float64Array]> = [];
    const nears: number[] = [];
    const views: Array<{ eye: Vec3; yaw: number }> = [];
    const saveDir = process.env.SAVE ? path.join(process.env.SAVE, name, String(ci)) : undefined;
    if (saveDir) fs.mkdirSync(saveDir, { recursive: true });
    for (let i = 0; i < sc.path.length; i++) {
      const prev = sc.path[Math.max(0, i - 4)]!, now = sc.path[i]!;
      if (Math.hypot(now.x - prev.x, now.z - prev.z) > 0.05) entity.yaw = Math.atan2(-(now.x - prev.x), -(now.z - prev.z));
      entity.position = now;
      const r = cam.step(0.05);
      if (painter?.paint(cam.shellCells()) && painted < 0) painted = await page.evaluate('window.__geo || 0');
      if (i % 10) continue;
      // Glass painted since the last picture: wait (up to 3 s) for the worker's new meshes.
      if (painted >= 0) {
        await page.waitForFunction(`(window.__geo || 0) > ${painted}`, undefined, { polling: 20, timeout: 3000 }).catch(() => undefined);
        await sleep(100);
        painted = -1;
      }
      sock.emit('position', { pos: now, yaw: entity.yaw, addMesh: true });
      sock.emit('position', { pos: r.eye.offset(0, -1.6, 0), yaw: r.yaw, pitch: r.pitch });
      sent += 2;
      await page.waitForFunction(`(window.__pos || 0) >= ${sent}`, undefined, { polling: 10 });
      // The page eases the camera to a new place over 50 ms (from the event, by the clock): draw after.
      await sleep(70);
      await page.evaluate('window.__frame()');
      specs.push(spectrum(await page.evaluate(GRAB)));
      nears.push(nearest(sc.world.sync, r));
      views.push({ eye: r.eye.clone(), yaw: r.yaw });
      if (saveDir) fs.writeFileSync(path.join(saveDir, `${String(i / 10).padStart(5, '0')}.jpg`), await page.screenshot({ type: 'jpeg', quality: 80 }));
    }
    // The real blocks back for the next checkout.
    if (painter?.paint([])) await sleep(1000);
    const dx: number[] = [];
    for (let i = 1; i < specs.length; i++) dx.push(slide(specs[i - 1]!, specs[i]!));
    const rev = reversalsOf(dx);
    if (process.env.MARKS) {
      // Each reversal by cause: the camera's turn alone accounts for both slides ("turn": the slide
      // the turn makes, fitted over the scene, 1.5 pixels or more and the same way as each slide), or
      // the camera moving across ("move": it went one way and straight back across its view), else "scene".
      const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
      const dyaw = dx.map((_, k) => wrap(views[k + 1]!.yaw - views[k]!.yaw));
      const side = dx.map((_, k) => views[k + 1]!.eye.minus(views[k]!.eye).dot(new Vec3(Math.cos(views[k]!.yaw), 0, -Math.sin(views[k]!.yaw))));
      let num = 0, den = 0;
      dx.forEach((v, k) => { if (Math.abs(dyaw[k]!) > 0.02 && Math.abs(dyaw[k]!) < 0.5) { num += dyaw[k]! * v; den += dyaw[k]! ** 2; } });
      const kfit = den ? num / den : 0;
      const cause = { turn: 0, move: 0, scene: 0 };
      for (const j of rev) {
        const a = j - 1, b = j;
        const pa = kfit * dyaw[a]!, pb = kfit * dyaw[b]!;
        if (Math.sign(pa) === Math.sign(dx[a]!) && Math.sign(pb) === Math.sign(dx[b]!) && Math.abs(pa) >= 1.5 && Math.abs(pb) >= 1.5) cause.turn++;
        else if (Math.sign(side[a]!) * Math.sign(side[b]!) < 0 && Math.min(Math.abs(side[a]!), Math.abs(side[b]!)) > 0.1) cause.move++;
        else cause.scene++;
      }
      console.log(`    ${name} ${ci}: ${kfit.toFixed(0)} px a radian of turn; reversals by cause ${JSON.stringify(cause)}`);
    }
    const big = dx.filter((v) => Math.abs(v) >= 3).length;
    const mean = dx.reduce((a, v) => a + Math.abs(v), 0) / Math.max(1, dx.length);
    const t = totals[ci]!;
    t.pairs += dx.length; t.rev += rev.length; t.big += big; t.sum += mean * dx.length;
    line.push(`${String(rev.length).padStart(3)} rev ${String(big).padStart(3)} big ${mean.toFixed(1).padStart(4)} mean`);
    if (process.env.MARKS) console.log(`    ${name} ${ci}: reversals at ${rev.map((k) => `${(k / 2).toFixed(1)}(${Math.min(nears[k - 1]!, nears[k]!, nears[k + 1]!).toFixed(1)})`).join(' ')}`);
    if (process.env.MARKS) {
      const bands = [0.5, 1, 1.5, 2, 3, 99];
      const hist = (ks: number[]) => bands.map((b, j) => ks.filter((k) => k >= (bands[j - 1] ?? 0) && k < b).length).join('/');
      const all = nears.slice(1, -1).map((_, k) => Math.min(nears[k]!, nears[k + 1]!, nears[k + 2]!));
      console.log(`    nearest drawn block in sight, <0.5/1/1.5/2/3/more: reversals ${hist(rev.map((k) => Math.min(nears[k - 1]!, nears[k]!, nears[k + 1]!)))}, all pictures ${hist(all)}`);
    }
  }
  console.log(`${name.padEnd(9)} ${String(Math.floor(sc.path.length / 10)).padStart(4)} pictures | ${line.join(' | ')}`);
  await page.close();
  io.close();
  server.close();
}
console.log(`${'all'.padEnd(9)} ${String(totals[0]!.pairs).padStart(4)} pairs    | ${totals.map((t) => `${String(t.rev).padStart(3)} rev ${String(t.big).padStart(3)} big ${(t.sum / Math.max(1, t.pairs)).toFixed(1).padStart(4)} mean`).join(' | ')}`);
console.log('(rev: two slides in a row of 3+ pixels in 192 going opposite ways; big: slides of 3+ pixels; mean: mean slide in pixels)');
await browser.close();
process.exit(0);
