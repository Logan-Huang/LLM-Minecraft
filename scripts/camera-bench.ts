// The follow camera (steady, as in the timelapse) over made-up scenes and walks recorded in two woods and a basalt delta,
// two pictures a second: how many pictures are nothing but rock with the bot out of them, have the
// bot hidden behind rock or leaves or out of the middle of the picture, or are taken from inside the
// bot (the viewer draws it: from inside its head the picture is the inside of its head) or from inside
// leaves, and how often the camera jumps, turns sharply, or turns one way and straight back.
//   npx tsx scripts/camera-bench.ts [other checkout]   (another checkout: compare its camera code)
//   MARKS=999 npx tsx scripts/camera-bench.ts          (every marked picture, not the first 14)
//   SCENES=mine58,cave1 MODES=1 npx tsx scripts/camera-bench.ts   (only those scenes; print each change of the camera's way)
import type { Bot } from 'mineflayer';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Vec3 } from 'vec3';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(process.argv[2] ?? root);
const { FollowCamera, STEADY_CAMERA } = await import(`${src}/src/viewer/index.ts`);
const require = createRequire(`${root}/package.json`);
const VERSION = '1.21.4';
const mcData = require('minecraft-data')(VERSION);
const World = require('prismarine-world')(VERSION);
const Chunk = require('prismarine-chunk')(VERSION);
const ROCK = mcData.blocksByName.stone.defaultState;
async function mkWorld(solid: (x: number, y: number, z: number) => boolean, box: [number, number, number, number, number, number], chunks = 3) {
  const world = new World(null);
  for (let cx = -chunks; cx <= chunks; cx++) for (let cz = -chunks; cz <= chunks; cz++) await world.setColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
  const [x0, y0, z0, x1, y1, z1] = box;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) if (solid(x, y, z)) await world.setBlockStateId(new Vec3(x, y, z), ROCK);
  return world.sync;
}
/** A world from a function giving each cell's block state (0 for air). */
async function mkWorldOf(state: (x: number, y: number, z: number) => number, box: [number, number, number, number, number, number], chunks = 3) {
  const world = new World(null);
  for (let cx = -chunks; cx <= chunks; cx++) for (let cz = -chunks; cz <= chunks; cz++) await world.setColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
  const [x0, y0, z0, x1, y1, z1] = box;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
    const st = state(x, y, z);
    if (st) await world.setBlockStateId(new Vec3(x, y, z), st);
  }
  return world.sync;
}
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
type Scene = { name: string; world: any; path: Vec3[] }; // path: bot feet positions, one per 0.05 s
const scenes: Scene[] = [];
const lerpPath = (pts: Vec3[], speed: number) => {
  const out: Vec3[] = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!, b = pts[i]!; const n = Math.max(1, Math.round(a.distanceTo(b) / (speed * 0.05)));
    for (let k = 0; k < n; k++) out.push(a.plus(b.minus(a).scaled(k / n)));
  }
  return out;
};
// 1. Staircase down from the open surface (top at 64) to y 30, heading +x, then a tunnel at 30. Slow (digging).
{
  const dug = new Set<string>();
  const pts: Vec3[] = [new Vec3(-20.5, 64, 0.5), new Vec3(0.5, 64, 0.5)];
  let y = 64;
  for (let x = 1; y > 30; x++) { y -= 1; for (let d = 0; d < 3; d++) dug.add(`${x},${y + d}`); pts.push(new Vec3(x + 0.5, y, 0.5)); }
  for (let x = 35; x < 60; x++) { dug.add(`${x},30`); dug.add(`${x},31`); pts.push(new Vec3(x + 0.5, 30, 0.5)); }
  const world = await mkWorld((x, yy, z) => yy < 64 && !(z === 0 && dug.has(`${x},${yy}`)), [-40, 20, -40, 60, 63, 40], 4);
  scenes.push({ name: 'staircase', world, path: [...lerpPath(pts.slice(0, 2), 4.3), ...lerpPath(pts.slice(1), 1.2)] });
}
// 2. Straight 1x1 shaft dug down from the surface (top 64) to 40, then out along a tunnel.
{
  const world = await mkWorld((x, y, z) => y < 64 && !((x === 0 && z === 0 && y >= 40) || (z === 0 && x >= 0 && x <= 20 && (y === 40 || y === 41))), [-30, 30, -30, 30, 63, 30]);
  const pts = [new Vec3(-15.5, 64, 0.5), new Vec3(0.5, 64, 0.5), ...Array.from({ length: 24 }, (_, i) => new Vec3(0.5, 63 - i, 0.5)), new Vec3(0.5, 40, 0.5), new Vec3(20.5, 40, 0.5)];
  scenes.push({ name: 'shaft', world, path: [...lerpPath(pts.slice(0, 2), 4.3), ...lerpPath(pts.slice(1, -1), 1), ...lerpPath(pts.slice(-2), 3)] });
}
// 3. Recording 49's drop: walk on the top, step down two at once into a short trench, then a tunnel.
{
  const dug = new Set<string>();
  for (const y of [63, 64, 65]) dug.add(`1,${y}`);
  for (const y of [62, 63, 64, 65]) dug.add(`2,${y}`);
  for (let x = 3; x <= 14; x++) for (const y of [62, 63]) dug.add(`${x},${y}`);
  const world = await mkWorld((x, y, z) => y <= 65 && !(z === 0 && dug.has(`${x},${y}`)), [-30, 50, -30, 30, 65, 30]);
  const pts = [new Vec3(-14.5, 66, 0.5), new Vec3(0.5, 66, 0.5), new Vec3(1.5, 64, 0.5), new Vec3(1.5, 63, 0.5), new Vec3(2.5, 62, 0.5), new Vec3(14.5, 62, 0.5)];
  scenes.push({ name: 'drop', world, path: [...lerpPath(pts.slice(0, 2), 4.3), ...lerpPath(pts.slice(1, 5), 1.6), ...lerpPath(pts.slice(4), 2)] });
}
// 4. A winding cave: random air pockets round a tunnel, walked at 3 b/s (deep, rock over everything).
for (const s of [1, 2, 3]) {
  seed = s * 977;
  const air = new Set<string>();
  const pts: Vec3[] = [];
  let x = -30, z = 0, dir = 0;
  for (let i = 0; i < 70; i++) {
    if (rnd() < 0.2) dir = (dir + (rnd() < 0.5 ? 1 : 3)) % 4;
    const [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][dir]!;
    if (Math.abs(z + dz) > 25 || x + dx > 30 || x + dx < -35) { dir = 0; continue; }
    x += dx; z += dz;
    air.add(`${x},20,${z}`); air.add(`${x},21,${z}`);
    if (rnd() < 0.35) for (let k = 0; k < 6; k++) air.add(`${x + Math.floor(rnd() * 5) - 2},${20 + Math.floor(rnd() * 4)},${z + Math.floor(rnd() * 5) - 2}`);
    pts.push(new Vec3(x + 0.5, 20, z + 0.5));
  }
  const world = await mkWorld((xx, y, zz) => !air.has(`${xx},${y},${zz}`), [-40, 10, -35, 36, 45, 35]);
  scenes.push({ name: `cave${s}`, world, path: lerpPath(pts, 3) });
}
// 5. Open hilly ground with overhangs: walk across.
{
  seed = 4242;
  const h = (x: number, z: number) => 64 + Math.round(3 * Math.sin(x / 5) + 2 * Math.cos(z / 7));
  const over = new Set<string>();
  for (let i = 0; i < 40; i++) { const ox = Math.floor(rnd() * 60) - 30, oz = Math.floor(rnd() * 20) - 10; for (let k = 0; k < 4; k++) over.add(`${ox + k},${h(ox, oz) + 3},${oz}`); }
  const world = await mkWorld((x, y, z) => y < h(x, z) || over.has(`${x},${y},${z}`), [-40, 55, -30, 40, 72, 30]);
  const pts: Vec3[] = [];
  for (let x = -30; x <= 30; x++) { const z = Math.round(6 * Math.sin(x / 9)); pts.push(new Vec3(x + 0.5, h(x, z), z + 0.5)); }
  scenes.push({ name: 'hills', world, path: lerpPath(pts, 4) });
}
// 6. Recording 52's worst stretch, hunting chickens in a wood of oak and birch: a test bot walked for
// 3 minutes through that wood on a test server
// (the same seed, so the same trees), its feet saved at every tick with the blocks round its path
// (scripts/bench/wood52.json.gz). Moved near 0, 0.
// 7. The same for the oaks where recording 53 began (wood53), a walk the wood camera was not tuned on.
// 8. The same in the Nether (basalt53): 3 minutes from where recording 53's bot went into a basalt
// delta, where its pictures turned one way and straight back most, over the columns and, digging
// where it had to, down into the caves under them.
// 9. The same in the nether fortress where recording 56's bot fought blazes (fortress56): 3 minutes
// to and fro through its corridors and the basalt round them, digging where it had to; and (tour56)
// 3 minutes from floor to floor of it, 20 to 50 blocks a leg, as killBlazes walks a fortress over.
// 10. Recording 58's most back-and-forth stretch (mine58): 2 min 48 s of its own bot (feet from the
// camera log) mining iron in a shallow cave under a hill, with the blocks as the server saved them
// just after (dug out as the bot left them).
// 11. Recording 58's wood (wood58): 3 minutes of its own bot, the same way, fighting spiders, breaking
// gravel for flint and looking for chickens among oaks, where its pictures turned one way and straight
// back most (the camera on its trail).
// 12. Recording 59's wood (wood59): 3 minutes of its own bot at night among spruce, oak and birch,
// hunting chickens for feathers and fighting what came, where its pictures turned one way and
// straight back most (67 of its 223, the camera on its trail under the leaves).
// 13. Recording 60's wood (wood60): 2 min 30 s of its own bot by day among oaks and birches on a
// hillside, after chickens, string and flint, where its pictures turned one way and straight back
// most (46 of its 461 in 17:00-19:00, the camera on its trail under the leaves, below the bot and
// looking up at it).
// 14. Recording 62's wood (wood62): 2 min 30 s of its own bot climbing out of a pit by a zombie
// spawner, up a shaft into a wood of oaks and birches on a hillside, and on through it
// (12:00-14:30), where its camera was in the leaves.
// 15. Recording 62's Nether fortress (tunnel62): 3 minutes of its own bot in a fortress's corridors and
// covered ways and its tunnels by them (1:18:42-1:21:42), round its worst minute for shake.
// 16. Recording 62's Nether climb (climb62): 2 minutes of its own bot in netherrack under a fortress,
// digging and pillaring up 10 blocks to the fortress floor (1:42:00-1:44:00); at 1:43 its pictures
// turned one way and straight back 17 times, more than in any other minute in the Nether but 1:19.
// 17. Recording 64's wood (wood64): 1 min 30 s of its own bot on a hillside among birches, running
// from a creeper and after spiders for string (23:37-25:07), where its pictures turned one way and
// straight back most (31 times, the most of any 1 min 30 s in its first 45 minutes; the camera on
// its trail under the leaves).
// 18. Recording 66's jungle (jungle66): 1 min 30 s of its own bot among jungle trees, after sheep for
// a bed (5:27-6:57), where some of its pictures were nothing but a trunk or leaves at the lens.
// 19. Recording 69's wood (wood69): 3 minutes of its own bot at nightfall among spruces and oaks, waiting
// for spiders and fighting zombies (19:00-22:00), its worst minutes for shake (22 in its worst minute;
// 221 of its 596 with the camera on its trail under the leaves).
// 20. Recording 72's camp (camp72): 2 min 30 s of its own bot by a nether fortress (1:40:00-1:42:30
// of the clock, 56 to 58 minutes in), walking about its bridges and then walling itself in, out of
// the blazes' fire, where it camped 5 minutes and more; the picture from its eyes all that time.
for (const name of ['wood52', 'wood53', 'basalt53', 'fortress56', 'tour56', 'mine58', 'wood58', 'wood59', 'wood60', 'wood62', 'tunnel62', 'climb62', 'wood64', 'jungle66', 'wood69', 'camp72', 'nether85']) {
  const { gunzipSync } = await import('node:zlib');
  const { readFileSync } = await import('node:fs');
  const d = JSON.parse(gunzipSync(readFileSync(`${root}/scripts/bench/${name}.json.gz`)).toString());
  const [x0, y0, z0, x1, y1, z1] = d.box as number[];
  const ox = Math.floor((x0! + x1!) / 2), oz = Math.floor((z0! + z1!) / 2);
  const ny = y1! - y0! + 1, nz = z1! - z0! + 1;
  const ids: number[] = d.palette.map((n: string) => mcData.blocksByName[n]?.defaultState ?? 0); // newer plants: air
  const cells = new Uint16Array((x1! - x0! + 1) * ny * nz);
  let at = 0;
  for (let i = 0; i < d.runs.length; i += 2) cells.fill(ids[d.runs[i]]!, at, (at += d.runs[i + 1]));
  const world = await mkWorldOf((x, y, z) => {
    const ix = x + ox - x0!, iy = y - y0!, iz = z + oz - z0!;
    return ix < 0 || iy < 0 || iz < 0 || ix > x1! - x0! || iy >= ny || iz >= nz ? 0 : cells[(ix * ny + iy) * nz + iz]!;
  }, [x0! - ox, y0!, z0! - oz, x1! - ox, y1!, z1! - oz], Math.max(4, Math.ceil(Math.max(x1! - x0!, z1! - z0!) / 32) + 1));
  scenes.push({ name, world, path: d.path.map(([x, y, z]: number[]) => new Vec3(x! - ox, y!, z! - oz)) });
}
// Fences, walls, bars, panes and chains: drawn thin, so neither rock nor a screen here. The viewer
// draws the faces of the rock beside one: from a camera in a fortress bridge's wall, looking along its
// railing of bricks and fence posts, a brick face past each post hides the bot (tour56: 27 pictures,
// not the 6 counted while the posts were rock). The camera itself still takes them for rock: taking
// them for gaps brought it out of the railings for 29 fewer of these but 10 more turns back and
// forth and 17 more pictures with the bot off to the side (fortress56 the most).
const thin = (b: any) => /(?:_fence|_wall|iron_bars|_pane|^chain)$/.test(b?.name ?? '');
const isLeaves = (b: any) => Boolean(b && b.boundingBox === 'block' && b.transparent && !thin(b));
const isRock = (b: any) => Boolean(b && b.boundingBox === 'block' && !b.transparent && !thin(b));
const wrapPi = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const view = (r: any) => new Vec3(-Math.sin(r.yaw) * Math.cos(r.pitch), Math.sin(r.pitch), -Math.cos(r.yaw) * Math.cos(r.pitch));
// The first face drawn along a ray: from inside rock, the rock's own faces are culled until the ray is out in air.
const firstFace = (w: any, from: Vec3, dir: Vec3, len: number) => {
  let air = !isRock(w.getBlock(from.floored()));
  for (let s = 0.02; s < len; s += 0.02) { const solid = isRock(w.getBlock(from.plus(dir.scaled(s)).floored())); if (!solid) air = true; else if (air) return s; }
  return Infinity;
};
// What the picture shows along a ray: the first block drawn (rock from inside rock is culled, as in
// firstFace; leaves, logs and the rest are drawn), else a point far off (the sky).
const firstDrawn = (w: any, from: Vec3, dir: Vec3, len = 48) => {
  let air = !isRock(w.getBlock(from.floored()));
  for (let s = 0.05; s < len; s += 0.05) {
    const b = w.getBlock(from.plus(dir.scaled(s)).floored());
    if (!b || b.boundingBox !== 'block') air = true;
    else if (air || !isRock(b)) return from.plus(dir.scaled(s));
  }
  return from.plus(dir.scaled(200));
};
// The picture's pan between two pictures, in pixels of 192 across (as shake.py measures it): what a
// grid of 20 rays saw in the last picture, put into this one's view, the median slide across. The
// camera turning moves everything; the camera moving sideways moves the trunks and leaves close by
// most. Recording 60's own camera, as its log has it, through wood60 (REPLAY): 27 pans one way and
// straight back, with 3 turns so; its pictures in that wood went so 46 times in 17:00-19:00.
const TAN_H = Math.tan((75 / 2) * Math.PI / 180) * (16 / 9);
const gridDirs = (r: any) => {
  const fwd = view(r); const right = new Vec3(Math.cos(r.yaw), 0, -Math.sin(r.yaw)); const up = right.cross(fwd).scaled(-1);
  const out: Vec3[] = [];
  for (const sx of [-0.8, -0.4, 0, 0.4, 0.8]) for (const sy of [-0.6, -0.2, 0.2, 0.6]) {
    const dir = fwd.plus(right.scaled(sx * TAN_H)).plus(up.scaled(sy * Math.tan((75 / 2) * Math.PI / 180))); out.push(dir.scaled(1 / dir.norm()));
  }
  return out;
};
const screenX = (r: any, p: Vec3) => {
  const v = p.minus(r.eye); const z = v.dot(view(r)); if (z < 0.2) return undefined;
  return (v.dot(new Vec3(Math.cos(r.yaw), 0, -Math.sin(r.yaw))) / z / TAN_H) * 96;
};
let tot = { frames: 0, filled: 0, hidden: 0, jumps: 0, turns: 0, off: 0, inBot: 0, eyes: 0, leafHid: 0, inLeaf: 0, wobble: 0, sway: 0, pans: 0, panSum: 0, panN: 0, lookUp: 0 };
for (const sc of scenes.filter((x) => !process.env.SCENES || process.env.SCENES.split(',').includes(x.name))) {
  const entity = { position: sc.path[0]!.clone(), yaw: 0, pitch: 0 };
  const cam = new FollowCamera({ entity, world: sc.world } as unknown as Bot, STEADY_CAMERA);
  // REPLAY=<camera log>@<recording start, ISO>@<minute the scene starts>: the camera the recording
  // logged instead of this code's, to tell what the camera did from what the pictures show.
  let replay: ((i: number) => any) | undefined;
  if (process.env.REPLAY) {
    const [file, startIso, fromMin] = process.env.REPLAY.split('@');
    const { readFileSync } = await import('node:fs');
    const log = readFileSync(file!, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const t0 = Date.parse(startIso!) + Number(fromMin) * 60_000;
    const [x0, , z0, x1, , z1] = (JSON.parse((await import('node:zlib')).gunzipSync(readFileSync(`${root}/scripts/bench/${sc.name}.json.gz`)).toString()).box as number[]);
    const ox = Math.floor((x0! + x1!) / 2), oz = Math.floor((z0! + z1!) / 2);
    let k = 0;
    replay = (i: number) => {
      const t = t0 + i * 50;
      while (k + 1 < log.length && log[k + 1].t <= t) k++;
      const e = log[k];
      return { eye: new Vec3(e.eye[0] - ox, e.eye[1], e.eye[2] - oz), yaw: e.yaw, pitch: e.pitch };
    };
  }
  for (let i = 0; i < 60; i++) cam.step(0.05);
  let frames = 0, filled = 0, hidden = 0, jumps = 0, turns = 0, off = 0, inBot = 0, eyes = 0, leafHid = 0, inLeaf = 0, wobble = 0, sway = 0, pans = 0, panSum = 0, panN = 0, lookUp = 0;
  let seen: Vec3[] = [];
  let lastPan = 0;
  let last: any;
  let lastTurn = 0;
  let lastShift = 0;
  const marks: string[] = [];
  let lastMode = '';
  sc.path.forEach((p, i) => {
    entity.position = p;
    const r = replay ? replay(i) : cam.step(0.05);
    if (process.env.MODES && cam.mode() !== lastMode) console.log(`  ${(i * 0.05).toFixed(2)} ${(lastMode = cam.mode())}`);
    if (process.env.TRACEALL && Math.abs(i * 0.05 - Number(process.env.TRACEALL)) <= 1.5) console.log(`   . ${(i * 0.05).toFixed(2)} ${replay ? '' : cam.mode()} bot ${p.toArray().map((v) => v.toFixed(2)).join(',')} eye ${r.eye.toArray().map((v: number) => v.toFixed(2)).join(',')} yaw ${r.yaw.toFixed(3)} pitch ${r.pitch.toFixed(3)}`);
    if (i % 10) return;
    frames++;
    // The world as the picture has it: the camera's shell (the walls it shows as glass), if any, as air.
    const shell = typeof cam.shellCells === 'function' && !replay ? new Set((cam.shellCells() as Vec3[]).map((q) => `${q.x},${q.y},${q.z}`)) : new Set<string>();
    const w = shell.size ? Object.assign(Object.create(sc.world), { getBlock: (q: Vec3) => (shell.has(`${Math.floor(q.x)},${Math.floor(q.y)},${Math.floor(q.z)}`) ? null : sc.world.getBlock(q)) }) : sc.world;
    const head = p.offset(0, 1.2, 0);
    const toHead = head.minus(r.eye); const d = toHead.norm();
    // The picture is nothing but rock: its middle and four corners (75 degrees high, 16:9) all on a face within 2.5 blocks.
    const corners = [[0, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]].map(([sx, sy]) => {
      const vy = Math.tan((75 / 2) * Math.PI / 180) * 0.85 * sy!, vx = vy === 0 && sx === 0 ? 0 : Math.tan((75 / 2) * Math.PI / 180) * (16 / 9) * 0.85 * sx!;
      const fwd = view(r); const right = new Vec3(Math.cos(r.yaw), 0, -Math.sin(r.yaw)); const up = right.cross(fwd).scaled(-1);
      const dir = fwd.plus(right.scaled(vx)).plus(up.scaled(vy)); return dir.scaled(1 / dir.norm());
    });
    const botSeen = d > 0.3 && firstFace(w, r.eye, toHead.scaled(1 / d), d - 0.3) >= d - 0.3 && Math.acos(Math.max(-1, Math.min(1, view(r).dot(toHead.scaled(1 / d))))) < 0.6;
    if (!botSeen && corners.every((c) => firstFace(w, r.eye, c, 2.5) < 2.5)) { filled++; marks.push(`F@${(i * 0.05).toFixed(1)}`); }
    if (d > 0.3 && firstFace(w, r.eye, toHead.scaled(1 / d), d - 0.3) < d - 0.3) { hidden++; marks.push(`H@${(i * 0.05).toFixed(1)}`); }
    if (d > 0.3 && Math.acos(Math.max(-1, Math.min(1, view(r).dot(toHead.scaled(1 / d))))) > 0.55) { off++; marks.push(`O@${(i * 0.05).toFixed(1)}`); }
    // Looking from (or gliding to) the bot's eyes: no room for the camera round it.
    if (cam.inside) { eyes++; marks.push(`E@${(i * 0.05).toFixed(1)}`); }
    // Inside the bot's model (half a block wide, its head's corners 0.36 from its middle; 1.8 high).
    if (Math.hypot(r.eye.x - p.x, r.eye.z - p.z) < 0.36 && r.eye.y > p.y && r.eye.y < p.y + 2) { inBot++; marks.push(`B@${(i * 0.05).toFixed(1)}`); }
    // Leaves between the camera and the bot (the viewer draws them: the bot behind a screen of
    // leaves), or round the camera itself (a picture of leaves close up).
    if (d > 0.3) {
      for (let t = 0.3; t < d - 0.3; t += 0.1) if (isLeaves(w.getBlock(r.eye.plus(toHead.scaled(t / d)).floored()))) { leafHid++; marks.push(`L@${(i * 0.05).toFixed(1)}`); break; }
    }
    if (isLeaves(w.getBlock(r.eye.floored()))) { inLeaf++; marks.push(`I@${(i * 0.05).toFixed(1)}`); }
    // Looking up at the bot from under it, more than 0.5 rad (29 degrees): mostly sky or leaves
    // (recording 60's hillside, from 2.5 blocks under the bot's feet, 65 degrees up).
    if (r.pitch > 0.5) { lookUp++; marks.push(`U@${(i * 0.05).toFixed(1)}`); }
    if (last) {
      // The view turning one way and then straight back between pictures (each turn over 1.7
      // degrees, about 3 of 192 pixels across, as in shake.py's reversals).
      const turn = wrapPi(r.yaw - last.yaw);
      if (Math.abs(turn) > 0.03 && Math.abs(lastTurn) > 0.03 && Math.sign(turn) !== Math.sign(lastTurn)) { wobble++; marks.push(`W@${(i * 0.05).toFixed(1)}`); }
      lastTurn = turn;
      // The picture sliding one way and then straight back: the turn, and the camera moving sideways
      // (the trees 6 blocks off move across the picture by that over 6 radians). Recording 59's
      // camera log in its wood: 15 turns one way and back in 3 minutes, and 40 slides sideways.
      const right = new Vec3(Math.cos(last.yaw), 0, -Math.sin(last.yaw));
      const shift = -turn + r.eye.minus(last.eye).dot(right) / 6;
      if (Math.abs(shift) > 0.03 && Math.abs(lastShift) > 0.03 && Math.sign(shift) !== Math.sign(lastShift)) { sway++; marks.push(`S@${(i * 0.05).toFixed(1)}`); }
      lastShift = shift;
      const slides = seen.map((p) => [screenX(last, p), screenX(r, p)]).filter(([u, v]) => u !== undefined && v !== undefined).map(([u, v]) => v! - u!).sort((x, y) => x - y);
      if (slides.length >= 5) {
        const pan = slides[Math.floor(slides.length / 2)]!;
        panSum += Math.abs(pan); panN++;
        if (Math.abs(pan) >= 3 && Math.abs(lastPan) >= 3 && Math.sign(pan) !== Math.sign(lastPan)) { pans++; marks.push(`P@${(i * 0.05).toFixed(1)}:${Math.round(lastPan)},${Math.round(pan)}`); }
        lastPan = pan;
        // TRACE=1: each picture's mode, the camera from the bot's head (across, up) and its look.
        if (process.env.TRACE) console.log(`  ${(i * 0.05).toFixed(1)} ${replay ? "" : cam.mode()} goal ${(cam as any).trailGoal ? (cam as any).trailGoal.minus(p).toArray().map((v: number) => v.toFixed(1)).join(",") : "-"} eye ${r.eye.minus(p).toArray().map((v: number) => v.toFixed(1)).join(",")} flat ${Math.hypot(r.eye.x - p.x, r.eye.z - p.z).toFixed(1)} up ${(r.eye.y - head.y).toFixed(1)} yaw ${r.yaw.toFixed(2)} pitch ${r.pitch.toFixed(2)} pan ${pan.toFixed(0)}`);
      }
      if (r.eye.distanceTo(last.eye) > 3) { jumps++; marks.push(`J@${(i * 0.05).toFixed(1)}:${r.eye.distanceTo(last.eye).toFixed(1)}`); }
      const a = Math.acos(Math.max(-1, Math.min(1, view(r).dot(view(last)))));
      if (a > 0.5) { turns++; marks.push(`T@${(i * 0.05).toFixed(1)}:${a.toFixed(2)}`); }
    }
    last = r;
    seen = gridDirs(r).map((dir) => firstDrawn(w, r.eye, dir));
  });
  tot = { frames: tot.frames + frames, filled: tot.filled + filled, hidden: tot.hidden + hidden, jumps: tot.jumps + jumps, turns: tot.turns + turns, off: tot.off + off, inBot: tot.inBot + inBot, eyes: tot.eyes + eyes, leafHid: tot.leafHid + leafHid, inLeaf: tot.inLeaf + inLeaf, wobble: tot.wobble + wobble, sway: tot.sway + sway, pans: tot.pans + pans, panSum: tot.panSum + panSum, panN: tot.panN + panN, lookUp: tot.lookUp + lookUp };
  const n3 = (v: number) => String(v).padStart(3);
  console.log(`${sc.name.padEnd(10)} frames ${String(frames).padStart(4)}  face-filled ${n3(filled)}  bot hidden ${n3(hidden)}  jumps>3 ${n3(jumps)}  turns>0.5rad ${n3(turns)}  off-frame ${n3(off)}  in-bot ${n3(inBot)}  eyes ${n3(eyes)}  leaf-hidden ${n3(leafHid)}  in-leaves ${n3(inLeaf)}  wobble ${n3(wobble)}  sway ${n3(sway)}  pan-backs ${n3(pans)}  pan ${(panSum / Math.max(1, panN)).toFixed(1)}px  looks-up ${n3(lookUp)}  ${marks.slice(0, Number(process.env.MARKS ?? 14)).join(' ')}`);
}
console.log(`TOTAL      frames ${tot.frames}  face-filled ${tot.filled}  bot hidden ${tot.hidden}  jumps>3 ${tot.jumps}  turns>0.5rad ${tot.turns}  off-frame ${tot.off}  in-bot ${tot.inBot}  eyes ${tot.eyes}  leaf-hidden ${tot.leafHid}  in-leaves ${tot.inLeaf}  wobble ${tot.wobble}  sway ${tot.sway}  pan-backs ${tot.pans}  pan ${(tot.panSum / Math.max(1, tot.panN)).toFixed(1)}px  looks-up ${tot.lookUp}`);
