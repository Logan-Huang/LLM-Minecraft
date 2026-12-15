import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { FollowCamera, rockExit, rockLine, STEADY_CAMERA } from '../../src/viewer/index.js';

const require = createRequire(import.meta.url);
const VERSION = '1.21.4';
const mcData = require('minecraft-data')(VERSION);
const World = require('prismarine-world')(VERSION);
const Chunk = require('prismarine-chunk')(VERSION);

/** A real prismarine world (what bot.world is), 3x3 chunks of air around 0,0, with the given blocks. */
async function realWorld(blocks: Array<[number, number, number, string]>, chunks = 1) {
  const world = new World(null);
  for (let cx = -chunks; cx <= chunks; cx++)
    for (let cz = -chunks; cz <= chunks; cz++) await world.setColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
  for (const [x, y, z, name] of blocks) await world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[name].defaultState);
  return world.sync;
}

/** A bot at (8.5, 64, 8.5) facing north (so the camera sits to the south, +z) in that world. */
function botIn(world: unknown) {
  const entity = { position: new Vec3(8.5, 64, 8.5), yaw: 0, pitch: -1.2 };
  return { bot: { entity, world } as unknown as Bot, entity };
}

/** A wall of `name` across the camera's side, `dz` blocks south of the bot. */
function wall(dz: number, name: string): Array<[number, number, number, string]> {
  const out: Array<[number, number, number, string]> = [];
  for (let x = 2; x <= 14; x++) for (let y = 60; y <= 76; y++) out.push([x, y, 8 + dz, name]);
  return out;
}

/** A bot stand-in: a position, a yaw, and a world whose raycast hits a wall at `wallAt` blocks (or nothing). */
function fakeBot(yaw = 0, wallAt?: number) {
  const entity = { position: new Vec3(0.5, 64, 0.5), yaw, pitch: -1.2 };
  const world = {
    raycast: (from: Vec3, dir: Vec3, range: number) =>
      wallAt !== undefined && wallAt < range ? { intersect: from.plus(dir.scaled(wallAt)) } : null,
  };
  return { bot: { entity, world } as unknown as Bot, entity };
}

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

test('the follow camera starts behind the bot (mineflayer yaw 0 = facing north, -z) and looks at it, slightly down', () => {
  const { bot } = fakeBot(0);
  const { eye, yaw, pitch } = new FollowCamera(bot).step();
  assert.ok(eye.z > 0.5 + 5, `camera south of the bot, got z=${eye.z}`);
  assert.ok(near(eye.x, 0.5), 'straight behind');
  assert.ok(eye.y > 65, 'above the bot');
  assert.ok(near(yaw, 0), `looks north, got yaw ${yaw}`);
  assert.ok(pitch < 0 && pitch > -0.8, `looks down a little, got ${pitch}`);
});

test('the follow camera swings round behind the direction of travel, easing in and out', () => {
  const { bot, entity } = fakeBot(0);
  const cam = new FollowCamera(bot);
  cam.step();
  // Walk west (-x) at 5 blocks a second: the camera heading turns towards π/2.
  const headings: number[] = [];
  for (let i = 0; i < 20; i++) {
    entity.position = entity.position.offset(-0.25, 0, 0);
    cam.step();
    headings.push(cam.heading);
  }
  assert.ok(cam.heading > 0.05 && cam.heading < 1, `after 1 s it has started to turn, got ${cam.heading}`);
  const steps = headings.slice(1).map((h, i) => h - headings[i]!);
  assert.ok(steps.every((d, i) => i === 0 || d >= steps[i - 1]! - 1e-9), 'the turn speeds up gently at first instead of jumping to full speed');
  for (let i = 0; i < 160; i++) {
    entity.position = entity.position.offset(-0.25, 0, 0);
    cam.step();
  }
  assert.ok(near(cam.heading, Math.PI / 2, 0.02), `then it settles behind the bot, got ${cam.heading}`);
  const { eye, yaw } = cam.step();
  assert.ok(eye.x > entity.position.x + 4, 'camera east of a bot walking west');
  assert.ok(near(yaw, Math.PI / 2, 0.1), `camera looks west, got ${yaw}`);
});

test('the camera log names the way the camera is in: the plain spot behind the bot in the open', () => {
  const { bot } = fakeBot(0);
  const cam = new FollowCamera(bot);
  for (let i = 0; i < 10; i++) cam.step();
  assert.equal(cam.mode(), 'spot0');
});

test('hops and steps do not shake the camera: its height moves far less than the bot\'s', () => {
  const { bot, entity } = fakeBot(0);
  const cam = new FollowCamera(bot);
  cam.step();
  const ys: number[] = [];
  for (let i = 0; i < 200; i++) {
    // Walking north while hopping a block up and down every half second.
    const hop = i % 10 < 5 ? 1 : 0;
    entity.position = new Vec3(0.5, 64 + hop, 0.5 - i * 0.2);
    const { eye } = cam.step();
    if (i > 60) ys.push(eye.y);
  }
  const spread = Math.max(...ys) - Math.min(...ys);
  assert.ok(spread < 0.35, `camera height varies ${spread.toFixed(2)} for a bot hopping 1 block`);
});

test('the camera glides: no jump between steps when the bot starts and stops walking', () => {
  const { bot, entity } = fakeBot(0);
  const cam = new FollowCamera(bot);
  let prev = cam.step().eye;
  let worst = 0;
  for (let i = 0; i < 120; i++) {
    if (i >= 20 && i < 60) entity.position = entity.position.offset(0, 0, -0.28); // sprinting north for 2 s
    const { eye } = cam.step();
    worst = Math.max(worst, eye.distanceTo(prev));
    prev = eye;
  }
  assert.ok(worst < 0.4, `largest camera move in one step ${worst.toFixed(2)} (the bot moves 0.28)`);
});

test('a teleport or respawn cuts to the new place instead of flying there', () => {
  const { bot, entity } = fakeBot(0);
  const cam = new FollowCamera(bot);
  cam.step();
  entity.position = new Vec3(500.5, 70, -300.5);
  const { eye } = cam.step();
  assert.ok(eye.distanceTo(entity.position) < 10, `camera next to the bot at once, ${eye.distanceTo(entity.position).toFixed(1)} away`);
});

test('leaves behind the bot pull the camera in front of them (real prismarine-world raycast)', async () => {
  const { bot, entity } = botIn(await realWorld(wall(3, 'oak_leaves')));
  const { eye } = new FollowCamera(bot).step();
  assert.ok(eye.z < 8 + 3, `camera on the bot's side of the leaves at z=11, got z=${eye.z.toFixed(2)}`);
  assert.ok(eye.distanceTo(entity.position.offset(0, 1.2, 0)) > 2.5, 'not pressed against the bot either');
});

/** Solid blocks filling x 0..16, y lo..hi, z 0..16, less the cells `open` says are air. */
function solid(lo: number, hi: number, open: (x: number, y: number, z: number) => boolean): Array<[number, number, number, string]> {
  const out: Array<[number, number, number, string]> = [];
  for (let x = 0; x <= 16; x++) for (let y = lo; y <= hi; y++) for (let z = 0; z <= 16; z++) if (!open(x, y, z)) out.push([x, y, z, 'stone']);
  return out;
}

/** Nothing between the bot and the camera that the viewer draws: no leaves, no rock face turned to it. */
function seen(world: any, eye: Vec3): boolean {
  const target = new Vec3(8.5, 65.2, 8.5);
  const len = eye.distanceTo(target);
  const dir = eye.minus(target).scaled(1 / len);
  return rockExit((q) => world.getBlock(q), target, dir, len) >= len - 1e-6 && !world.raycast(target, dir, len, (b: any) => b.transparent && b.boundingBox === 'block');
}

test('deep in rock the camera stays at its full distance: from inside rock the viewer shows a cutaway', async () => {
  const world = await realWorld(solid(56, 76, (x, y, z) => x === 8 && z === 8 && (y === 64 || y === 65)));
  const { bot } = botIn(world);
  const { eye } = new FollowCamera(bot).step();
  assert.ok(near(eye.distanceTo(new Vec3(8.5, 65.2, 8.5)), Math.hypot(7, 3.5), 1e-6), `full distance, got ${eye.distanceTo(new Vec3(8.5, 65.2, 8.5)).toFixed(2)}`);
  assert.ok(seen(world, eye));
});

test('a wall of rock behind the bot with air beyond: the camera does not come out the far side, where its face would hide the bot', async () => {
  // Before, the camera stood in the air beyond, looking at the wall (recording 31, in a ravine).
  const world = await realWorld(wall(3, 'stone'));
  const { bot } = botIn(world);
  const { eye } = new FollowCamera(bot).step();
  assert.ok(seen(world, eye), `the bot in sight from ${eye}`);
  assert.ok(eye.distanceTo(new Vec3(8.5, 65.2, 8.5)) > 3, 'not pressed against the bot');
});

test('out under the sky with a hill behind the bot, the camera stays out of the hill (no x-ray of its caves)', async () => {
  // Recording 32: on the grass at the foot of a hill, the camera sat inside the hill and the picture
  // was the caves in it. Rock from z 10 on, open sky over the bot.
  const world = await realWorld(solid(56, 76, (_x, _y, z) => z < 10));
  const { bot } = botIn(world);
  const cam = new FollowCamera(bot);
  for (let i = 0; i < 40; i++) {
    const { eye } = cam.step(0.05);
    const b = world.getBlock(eye.floored());
    assert.ok(!(b.boundingBox === 'block' && !b.transparent), `camera not inside the rock, at ${eye} (${b.name})`);
    assert.ok(seen(world, eye), `the bot in sight from ${eye}`);
  }
});

test('in a tunnel just under the grass the camera stays under the ground, not up in the sky looking at grass', async () => {
  // Ground up to y 66 (its top at 67), a tunnel two high along z at x 8, the bot in it.
  const world = await realWorld(solid(58, 66, (x, y, z) => x === 8 && (y === 64 || y === 65)));
  const { bot } = botIn(world);
  const { eye } = new FollowCamera(bot).step();
  assert.ok(eye.y < 67, `under the grass, got y ${eye.y.toFixed(2)}`);
  assert.ok(seen(world, eye), `the bot in sight from ${eye}`);
  assert.ok(eye.distanceTo(new Vec3(8.5, 65.2, 8.5)) > 2.5, 'not pressed against the bot');
});

test('rockExit: where a line comes out of rock, 0.3 short of it; the full length if it never does', () => {
  const rockBelow = (p: Vec3) => ({ boundingBox: 'block', transparent: p.y >= 10 });
  // From y 5.5 straight up: out of the rock at y 10.
  assert.ok(near(rockExit(rockBelow, new Vec3(0.5, 5.5, 0.5), new Vec3(0, 1, 0), 20), 4.5 - 0.3));
  // Never comes out within the length.
  assert.equal(rockExit(rockBelow, new Vec3(0.5, 5.5, 0.5), new Vec3(0, 1, 0), 4), 4);
  // Never in rock: from y 12 up, all see-through.
  assert.equal(rockExit(rockBelow, new Vec3(0.5, 12, 0.5), new Vec3(0, 1, 0), 9), 9);
  // On a slant, out through the top face where x = 3.5 + 4.5.
  const dir = new Vec3(1, 1, 0).normalize();
  assert.ok(near(rockExit(rockBelow, new Vec3(0.5, 5.5, 0.5), dir, 20), 4.5 * Math.SQRT2 - 0.3, 1e-9));
  // Coming down from the air: into the rock at y 10, 0.4 short of it; never out again.
  const down = rockLine(rockBelow, new Vec3(0.5, 15.5, 0.5), new Vec3(0, -1, 0), 20);
  assert.ok(near(down.entry, 5.5 - 0.4) && down.exit === 20, JSON.stringify(down));
});

test('inside a tree crown, the camera looks from the bot\'s eyes the way it was looking, and backs out once there is room', async () => {
  const box: Array<[number, number, number, string]> = [];
  for (let x = 7; x <= 10; x++) for (let y = 63; y <= 67; y++) for (let z = 7; z <= 10; z++) if (x < 8 || x > 8 || z < 8 || z > 8 || y < 64 || y > 65) box.push([x, y, z, 'oak_leaves']);
  const world = await realWorld(box);
  const { bot, entity } = botIn(world);
  const cam = new FollowCamera(bot, STEADY_CAMERA);
  let r = cam.step(0.05);
  assert.equal(cam.inside, true);
  // Just in front of its face (0.4 north of its eyes; the leaves are a block off), not inside its head.
  assert.ok(near(r.eye.y, 64 + 1.62) && near(r.eye.x, 8.5) && near(r.eye.z, 8.1) && near(r.yaw, 0), `eye position ${r.eye}, looking north as the camera was`);
  assert.ok(r.pitch < 0 && r.pitch > -0.5, `a little down, got ${r.pitch}`);
  // Digging its way through, the bot looks hard down, up and round from block to block (recording
  // 49's view from its eyes in a swamp's trees jerked with its head): the view stays put.
  const view = (q: { yaw: number; pitch: number }) => new Vec3(-Math.sin(q.yaw) * Math.cos(q.pitch), Math.sin(q.pitch), -Math.cos(q.yaw) * Math.cos(q.pitch));
  let worst = 0;
  let last = view(r);
  for (let i = 1; i <= 20 * 20; i++) {
    entity.yaw = [0, 1.6, -2.4, 3][Math.floor(i / 7) % 4]!;
    entity.pitch = [-1.5, 0.9, -0.3][Math.floor(i / 5) % 3]!;
    r = cam.step(0.05);
    if (i % 10 === 0) {
      const v = view(r);
      worst = Math.max(worst, Math.acos(Math.max(-1, Math.min(1, v.dot(last)))));
      last = v;
    }
  }
  assert.equal(cam.inside, true);
  assert.ok(worst < 0.01, `the view turned ${worst.toFixed(2)} rad from one picture to the next`);
  entity.position = new Vec3(8.5, 64, 40.5); // walked out into the open (a jump the heading ignores)
  r = cam.step();
  assert.equal(cam.inside, false);
  assert.ok(r.eye.distanceTo(entity.position) > 2, 'behind the bot again');
});

test('steady camera (timelapse): circling a tree trunk barely turns it from one frame (a second) to the next', () => {
  // Round a trunk at 1.5 blocks, once every 4 s, as when the bot chops a tree from each side; the
  // camera stepped at 20 Hz and looked at once a second, as the timelapse does.
  const turns = (steady: boolean) => {
    const { bot, entity } = fakeBot(0);
    const cam = new FollowCamera(bot, steady ? STEADY_CAMERA : {});
    let last = cam.step(0.05).yaw;
    let worst = 0;
    for (let i = 1; i <= 20 * 20; i++) {
      const t = i * 0.05;
      entity.position = new Vec3(0.5 + 1.5 * Math.sin((t * Math.PI) / 2), 64, 0.5 + 1.5 * Math.cos((t * Math.PI) / 2));
      const { yaw } = cam.step(0.05);
      if (i % 20 === 0) {
        worst = Math.max(worst, Math.abs(Math.atan2(Math.sin(yaw - last), Math.cos(yaw - last))));
        last = yaw;
      }
    }
    return worst;
  };
  const plain = turns(false);
  const steady = turns(true);
  assert.ok(steady < 0.3, `steady: at most 0.3 rad between frames, got ${steady.toFixed(2)}`);
  assert.ok(steady < plain / 2, `steadier than the live camera (${plain.toFixed(2)} rad), got ${steady.toFixed(2)}`);
});

test('steady camera: after a turn onto a long straight walk it still comes round behind the bot', () => {
  const { bot, entity } = fakeBot(0);
  const cam = new FollowCamera(bot, STEADY_CAMERA);
  // Walking east (+x) at 4 blocks a second for 20 s: behind the bot is west of it.
  for (let i = 1; i <= 400; i++) {
    entity.position = new Vec3(0.5 + i * 0.2, 64, 0.5);
    cam.step(0.05);
  }
  const { eye } = cam.step(0.05);
  assert.ok(eye.x < entity.position.x - 4, `camera west of the bot, got ${eye.x.toFixed(1)} vs ${entity.position.x.toFixed(1)}`);
  assert.ok(Math.abs(eye.z - entity.position.z) < 2, `nearly straight behind, z off by ${(eye.z - entity.position.z).toFixed(1)}`);
});

test('steady camera: in a cave whose room behind the bot comes and goes each second, it stays pulled in instead of pumping in and out', () => {
  // Air pockets in the rock behind a bot walking a cave: 3.5 blocks of room one second, the full
  // distance the next. Stepped at 20 Hz, looked at once a second (the timelapse), as recording 36's
  // most back-and-forth stretch was.
  // Looked at once a second, at any point of the second (the timelapse's pictures are not in step
  // with the rock): the live camera, pulled in at once and easing out over the second, pumps at some.
  const jumps = (steady: boolean, phase = 15) => {
    const room = { wallAt: 3.5 as number | undefined };
    const entity = { position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: -1.2 };
    const world = {
      raycast: (from: Vec3, dir: Vec3, range: number) =>
        room.wallAt !== undefined && room.wallAt < range ? { intersect: from.plus(dir.scaled(room.wallAt)) } : null,
    };
    const cam = new FollowCamera({ entity, world } as unknown as Bot, steady ? STEADY_CAMERA : {});
    cam.step(0.05);
    const frames: number[] = [];
    for (let i = 1; i <= 20 * 20; i++) {
      room.wallAt = Math.floor(i / 20) % 2 === 0 ? 3.5 : undefined;
      const { eye } = cam.step(0.05);
      if (i % 20 === phase) frames.push(eye.distanceTo(entity.position.offset(0, 1.2, 0)));
    }
    let count = 0;
    for (let i = 1; i < frames.length; i++) if (Math.abs(frames[i]! - frames[i - 1]!) > 1) count++;
    // Then the room stays: it eases back out.
    room.wallAt = undefined;
    let eye = cam.step(0.05).eye;
    for (let i = 0; i < 20 * 10; i++) eye = cam.step(0.05).eye;
    return { count, after: eye.distanceTo(entity.position.offset(0, 1.2, 0)), inside: cam.inside };
  };
  const plain = jumps(false);
  const steady = jumps(true);
  assert.ok(plain.count >= 9, `the live camera pumps in and out (it is meant to follow closely), got ${plain.count} jumps`);
  assert.equal(steady.count, 0, 'the steady camera does not jump by more than a block from one frame to the next');
  for (let phase = 0; phase < 20; phase++) assert.equal(jumps(true, phase).count, 0, `nor looked at ${phase * 0.05} s into the second`);
  assert.ok(steady.after > 5, `once the room has stayed it is back out behind the bot, got ${steady.after.toFixed(1)}`);
  assert.equal(steady.inside, false);
});

/** Degrees between where the camera looks and the point `at`: 0 is the middle of the picture. */
function offCentre(eye: Vec3, yaw: number, pitch: number, at: Vec3): number {
  const view = new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
  const to = at.minus(eye).normalize();
  return (Math.acos(Math.max(-1, Math.min(1, view.dot(to)))) * 180) / Math.PI;
}

// The steady camera glides; these three keep the bot in its picture all the same (recording 46: the
// bot ran out of the picture from a creeper, and a hill's face filled it as the bot went under).

test('steady camera: a bot falling down a shaft stays near the middle of the picture', () => {
  const { bot, entity } = fakeBot(0);
  const cam = new FollowCamera(bot, STEADY_CAMERA);
  for (let i = 0; i < 60; i++) cam.step(0.05);
  let worst = 0;
  let v = 0;
  for (let i = 1; i <= 80; i++) {
    v = Math.min(40, v + 32 * 0.05);
    entity.position = entity.position.offset(0, -v * 0.05, 0);
    const { eye, yaw, pitch } = cam.step(0.05);
    if (i % 10 === 0) worst = Math.max(worst, offCentre(eye, yaw, pitch, entity.position.offset(0, 0.9, 0)));
  }
  // Before the leash: 40 degrees, past the top of the picture (the viewer shows 37.5 up and down).
  assert.ok(worst < 25, `at most 25 degrees off the middle, got ${worst.toFixed(0)}`);
});

test('steady camera: under a wood\'s leaves, a bot winding left and right as it walks on does not swing the view to and fro', async () => {
  // Recording 58: winding through a wood, the camera on the bot's trail 4 to 5 blocks behind it, the
  // view turned 5 to 10 degrees one way and back between pictures. Here: leaves 2 and 3 blocks over
  // the bot, walking north at 4.3 blocks a second, a block and a half to each side and back every
  // 3 s; pictures every half second, as the timelapse takes them. The turns one way and straight
  // back between pictures (over 0.03 rad each, about 3 pixels of 192), summed over five points in
  // the weave where the pictures fall: from one alone the count goes by luck (at one, the camera
  // without the slow middle turned back 0 times, at each of the other four 10).
  const blocks: Array<[number, number, number, string]> = [];
  for (let x = -20; x <= 30; x++)
    for (let z = -30; z <= 46; z++) blocks.push([x, 63, z, 'grass_block'], [x, 66, z, 'oak_leaves'], [x, 67, z, 'oak_leaves']);
  const world = await realWorld(blocks, 2);
  const once = (centreLag: number | undefined, phase: number) => {
    const path: Vec3[] = [];
    for (let i = 0; i <= 20 * 16; i++) path.push(new Vec3(5.5 + 1.5 * Math.sin((i * 0.05 * 2 * Math.PI) / 3), 64, 44.5 - 4.3 * i * 0.05));
    const entity = { position: path[0]!.clone(), yaw: 0, pitch: 0 };
    const cam = new FollowCamera({ entity, world } as unknown as Bot, centreLag === undefined ? STEADY_CAMERA : { ...STEADY_CAMERA, centreLag });
    for (let i = 0; i < 40 + phase; i++) cam.step(0.05);
    let last = 0;
    let lastTurn = 0;
    let back = 0;
    let worst = 0;
    let first = true;
    path.forEach((p, i) => {
      entity.position = p;
      const { eye, yaw, pitch } = cam.step(0.05);
      if ((i + phase) % 10) return;
      if (!first) {
        const turn = Math.atan2(Math.sin(yaw - last), Math.cos(yaw - last));
        if (Math.abs(turn) > 0.03 && Math.abs(lastTurn) > 0.03 && Math.sign(turn) !== Math.sign(lastTurn)) back++;
        lastTurn = turn;
      }
      last = yaw;
      first = false;
      if (i > 60) worst = Math.max(worst, offCentre(eye, yaw, pitch, p.offset(0, 0.9, 0)));
    });
    return { back, worst };
  };
  const run = (centreLag?: number) => {
    const all = [0, 2, 4, 6, 8].map((phase) => once(centreLag, phase));
    return { back: all.reduce((n, r) => n + r.back, 0), worst: Math.max(...all.map((r) => r.worst)) };
  };
  // Measured: 40 turns back without the slow middle, 10 with it (the camera before recording 59's
  // changes: 30).
  const before = run(0);
  const now = run();
  assert.ok(before.back >= 5, `the view swung to and fro before (${before.back} turns back)`);
  assert.ok(now.back <= before.back / 3, `at most a third of the turns back (${before.back} before), got ${now.back}`);
  assert.ok(now.worst < 25, `the bot at most 25 degrees off the middle, got ${now.worst.toFixed(0)}`);
});

test('steady camera: a bot running across the picture stays in it, and the camera does not trail far behind', () => {
  const { bot, entity } = fakeBot(0);
  const cam = new FollowCamera(bot, STEADY_CAMERA);
  for (let i = 0; i < 60; i++) cam.step(0.05);
  let worst = 0;
  let furthest = 0;
  // Sprinting east (+x) at 5.6 blocks a second, the camera to the south: across the picture.
  for (let i = 1; i <= 160; i++) {
    entity.position = entity.position.offset(5.6 * 0.05, 0, 0);
    const { eye, yaw, pitch } = cam.step(0.05);
    if (i % 20 === 0) {
      worst = Math.max(worst, offCentre(eye, yaw, pitch, entity.position.offset(0, 0.9, 0)));
      furthest = Math.max(furthest, eye.distanceTo(entity.position));
    }
  }
  // Before: 31 degrees off the middle, and 20 blocks behind (its distance is 7.8).
  assert.ok(worst < 20, `at most 20 degrees off the middle, got ${worst.toFixed(0)}`);
  assert.ok(furthest < 11.5, `at most 11.5 blocks off, got ${furthest.toFixed(1)}`);
});

test('steady camera: under a wood\'s leaves 2 blocks over the bot it follows on the bot\'s own way, under them, without a jump or a look from its eyes', async () => {
  // Recording 52: hunting chickens in a wood whose crowns began 2 blocks over its feet, the bot wound
  // round trunk after trunk and turned back; every spot over its head was in the leaves, and the
  // camera hopped from spot to spot and into its eyes (the old camera: from its eyes in all 26
  // pictures of this walk). Leaves at 66 and 67 over a floor at 63, trunks beside the way.
  const blocks: Array<[number, number, number, string]> = [];
  for (let x = -14; x <= 30; x++)
    for (let z = -14; z <= 30; z++) blocks.push([x, 63, z, 'grass_block'], [x, 66, z, 'oak_leaves'], [x, 67, z, 'oak_leaves']);
  const trunks = [[10, 17], [6, 14], [11, 11], [13, 5], [7, 6], [4, 4], [2, 11], [4, 21], [11, 21], [9, 9]];
  for (const [x, z] of trunks) blocks.push([x!, 64, z!, 'oak_log'], [x!, 65, z!, 'oak_log']);
  const world = await realWorld(blocks);
  // Up the middle, round a loop, back down the way it came (towards the camera), and off to one side.
  const ways = [[8.5, 22.5], [8.5, 12.5], [12.5, 8.5], [8.5, 3.5], [3.5, 8.5], [8.5, 12.5], [8.5, 22.5], [2.5, 17.5]];
  const path: Vec3[] = [];
  for (let i = 1; i < ways.length; i++) {
    const [ax, az] = ways[i - 1]!;
    const [bx, bz] = ways[i]!;
    const n = Math.ceil(Math.hypot(bx! - ax!, bz! - az!) / (4.3 / 20));
    for (let k = 0; k < n; k++) path.push(new Vec3(ax! + ((bx! - ax!) * k) / n, 64, az! + ((bz! - az!) * k) / n));
  }
  const entity = { position: path[0]!.clone(), yaw: 0, pitch: 0 };
  const cam = new FollowCamera({ entity, world } as unknown as Bot, STEADY_CAMERA);
  for (let i = 0; i < 40; i++) cam.step(0.05);
  let last: Vec3 | undefined;
  let worstJump = 0;
  let hidden = 0;
  let pictures = 0;
  path.forEach((p, i) => {
    entity.position = p;
    const { eye } = cam.step(0.05);
    if (i % 10) return; // two pictures a second, as the timelapse takes them
    pictures++;
    assert.equal(cam.inside, false, `not from its eyes at ${i * 0.05} s`);
    assert.ok(eye.y < 66, `under the leaves at ${i * 0.05} s (eye at ${eye})`);
    assert.equal(world.getBlock(eye.floored())?.boundingBox, 'empty', `not in a leaf or a trunk at ${i * 0.05} s (eye at ${eye})`);
    const head = p.offset(0, 1.2, 0);
    const v = head.minus(eye);
    const d = v.norm();
    for (let t = 0.3; t < d - 0.3; t += 0.1) {
      if (world.getBlock(eye.plus(v.scaled(t / d)).floored())?.boundingBox === 'block') {
        hidden++;
        break;
      }
    }
    if (last) worstJump = Math.max(worstJump, eye.distanceTo(last));
    last = eye;
  });
  assert.ok(worstJump <= 3, `at most 3 blocks from one picture to the next, got ${worstJump.toFixed(1)}`);
  // A trunk passes between now and then (3 of 26 pictures when written).
  assert.ok(hidden <= 5, `the bot behind a trunk in at most 5 of ${pictures} pictures, got ${hidden}`);
});

test('steady camera: going up a wooded hillside, it keeps near the bot\'s height instead of dropping under it and looking up', async () => {
  // Recording 60: up a hillside wood after chickens, the camera on the bot's trail lagged in height
  // (and its spots down the slope were too low), 3 to 5 blocks under the bot's eyes, looking 40 to
  // 65 degrees up at it against the sky. A slope rising a block every 2, leaves 3 and 4 blocks over
  // the ground; up it, along the top, back down part way and up again.
  const ground = (z: number) => 63 + Math.max(0, Math.floor((z - 2) / 2));
  const blocks: Array<[number, number, number, string]> = [];
  for (let x = -12; x <= 20; x++)
    for (let z = -12; z <= 28; z++) {
      const g = ground(z);
      for (let y = 60; y <= g; y++) blocks.push([x, y, z, y === g ? 'grass_block' : 'dirt']);
      blocks.push([x, g + 4, z, 'oak_leaves'], [x, g + 5, z, 'oak_leaves']);
    }
  const world = await realWorld(blocks);
  const ways = [[4.5, -6.5], [4.5, 20.5], [10.5, 20.5], [10.5, 8.5], [4.5, 8.5], [4.5, 22.5]];
  const path: Vec3[] = [];
  for (let i = 1; i < ways.length; i++) {
    const [ax, az] = ways[i - 1]!;
    const [bx, bz] = ways[i]!;
    const n = Math.ceil(Math.hypot(bx! - ax!, bz! - az!) / (4.3 / 20));
    for (let k = 0; k < n; k++) {
      const z = az! + ((bz! - az!) * k) / n;
      path.push(new Vec3(ax! + ((bx! - ax!) * k) / n, ground(Math.floor(z)) + 1, z));
    }
  }
  const entity = { position: path[0]!.clone(), yaw: 0, pitch: 0 };
  const cam = new FollowCamera({ entity, world } as unknown as Bot, STEADY_CAMERA);
  for (let i = 0; i < 40; i++) cam.step(0.05);
  let worstUp = -Infinity;
  const low: string[] = [];
  path.forEach((p, i) => {
    entity.position = p;
    const { eye, pitch } = cam.step(0.05);
    if (i % 10) return; // two pictures a second, as the timelapse takes them
    worstUp = Math.max(worstUp, pitch);
    if (eye.y < p.y + 1.62 - 3) low.push(`${(i * 0.05).toFixed(1)} s`);
    assert.ok(Math.hypot(eye.x - p.x, eye.z - p.z) > 1 || eye.y > p.y + 1, `not under the bot at ${(i * 0.05).toFixed(1)} s`);
  });
  // The old camera: 0.69 rad up at most, and more than 3 blocks under the bot's eyes in 11 of 31 pictures.
  assert.ok(worstUp < 0.45, `at most 0.45 rad up at the bot, got ${worstUp.toFixed(2)}`);
  assert.deepEqual(low, [], 'never more than 3 blocks under its eyes');
});

test('steady camera: a bot walking from the open into a tunnel in a hill is never hidden by the hill', async () => {
  // A hill of rock (x -8..24, y 50..72, z -24..8) with a tunnel two high along z at x 8 from its face
  // at z 8 in to z -20; grass in front of it. The bot walks in from z 24 to z -16.
  const blocks: Array<[number, number, number, string]> = [];
  for (let x = -8; x <= 24; x++)
    for (let y = 50; y <= 72; y++) for (let z = -24; z <= 8; z++) if (!(x === 8 && (y === 64 || y === 65) && z >= -20)) blocks.push([x, y, z, 'stone']);
  for (let x = -8; x <= 24; x++) for (let z = 9; z <= 30; z++) blocks.push([x, 63, z, 'grass_block']);
  const world = await realWorld(blocks, 2);
  const entity = { position: new Vec3(8.5, 64, 24.5), yaw: 0, pitch: 0 };
  const cam = new FollowCamera({ entity, world } as unknown as Bot, STEADY_CAMERA);
  for (let i = 0; i < 100; i++) cam.step(0.05);
  const hidden: string[] = [];
  for (let i = 1; i <= 20 * 14; i++) {
    if (entity.position.z > -16) entity.position = entity.position.offset(0, 0, -4.3 * 0.05);
    const { eye } = cam.step(0.05);
    if (i % 20) continue;
    const t = entity.position.offset(0, 1.2, 0);
    const len = eye.distanceTo(t);
    if (rockExit((q) => world.getBlock(q), t, eye.minus(t).scaled(1 / len), len) < len - 1e-6) hidden.push(`z ${entity.position.z.toFixed(0)}`);
  }
  // Before: hidden behind the hill's face at z 3 and z -1, the camera still out on the grass.
  assert.deepEqual(hidden, []);
});

test('steady camera: walking round corners through a wood of rock columns, it glides in when a column comes between instead of jumping', async () => {
  // Columns of basalt one block wide every 3 blocks (as in a basalt delta), a floor and a roof; the bot
  // walks round five corners between them. At each corner the camera, still behind it the old way, has
  // a column between it and the bot. Before: 5 jumps of 5 to 9 blocks between pictures (two a second).
  const blocks: Array<[number, number, number, string]> = [];
  const m3 = (v: number) => ((v % 3) + 3) % 3;
  for (let x = -30; x <= 30; x++)
    for (let z = -30; z <= 30; z++) {
      blocks.push([x, 63, z, 'blackstone'], [x, 80, z, 'blackstone']);
      if (m3(x) === 0 && m3(z) === 0) for (let y = 64; y <= 79; y++) blocks.push([x, y, z, 'basalt']);
    }
  const world = await realWorld(blocks, 2);
  const way = [[-16.5, 1.5], [1.5, 1.5], [1.5, -10.5], [13.5, -10.5], [13.5, 4.5], [-1.5, 4.5], [-1.5, 16.5]].map(([x, z]) => new Vec3(x!, 64, z!));
  const path: Vec3[] = [];
  for (let i = 0; i + 1 < way.length; i++) {
    const a = way[i]!, b = way[i + 1]!;
    const n = Math.ceil(a.distanceTo(b) / (4.3 * 0.05));
    for (let k = 0; k < n; k++) path.push(a.plus(b.minus(a).scaled(k / n)));
  }
  const entity = { position: path[0]!.clone(), yaw: 0, pitch: 0 };
  const cam = new FollowCamera({ entity, world } as unknown as Bot, STEADY_CAMERA);
  for (let i = 0; i < 100; i++) cam.step(0.05);
  let last: Vec3 | undefined;
  const jumps: string[] = [];
  let run = 0, longest = 0;
  path.forEach((p, i) => {
    entity.position = p;
    const { eye } = cam.step(0.05);
    if (i % 10) return;
    if (last && eye.distanceTo(last) > 3) jumps.push(`${eye.distanceTo(last).toFixed(1)} at ${p.x.toFixed(0)},${p.z.toFixed(0)}`);
    last = eye;
    const t = p.offset(0, 1.2, 0);
    const len = eye.distanceTo(t);
    const hidden = rockExit((q) => world.getBlock(q), t, eye.minus(t).scaled(1 / len), len) < len - 1e-6;
    run = hidden ? run + 1 : 0;
    longest = Math.max(longest, run);
  });
  // Now 2 (where the bot was still hidden after a second and it cut to it), and the bot hidden for no
  // more than 2 pictures running.
  assert.ok(jumps.length <= 2, `jumps: ${jumps.join('; ')}`);
  assert.ok(longest <= 2, `hidden ${longest} pictures running`);
});

test('steady camera: stepping down two blocks at once into a trench, it never goes into the bot\'s eyes, and the point it looks at stays out of the rock', async () => {
  // Recording 49, in the Nether: the bot dug down from the top of the ground into a trench and on
  // under its roof. The point the camera looks at, lagging behind, cut through the corner of the
  // step; every spot round it was rock, the camera went into the bot's eyes for the hold, and two
  // pictures were nothing but netherrack. Ground (y 50..65, top at 66), the bot's way dug at z 8:
  // x 9 from y 63, x 10 from y 62, then a tunnel two high (y 62, 63) on to x 16.
  const dug = (x: number, y: number) => (x === 9 && y >= 63) || (x === 10 && y >= 62) || (x >= 11 && x <= 16 && (y === 62 || y === 63));
  const blocks: Array<[number, number, number, string]> = [];
  for (let x = -8; x <= 24; x++) for (let y = 50; y <= 65; y++) for (let z = -8; z <= 24; z++) if (!(z === 8 && dug(x, y))) blocks.push([x, y, z, 'netherrack']);
  const world = await realWorld(blocks, 2);
  const entity = { position: new Vec3(-6.5, 66, 8.5), yaw: -Math.PI / 2, pitch: 0 };
  const cam = new FollowCamera({ entity, world } as unknown as Bot, STEADY_CAMERA);
  const way: Vec3[] = [];
  for (let x = -6.5; x < 8.5; x += 4.3 * 0.05) way.push(new Vec3(x, 66, 8.5));
  const steps = [new Vec3(8.5, 66, 8.5), new Vec3(9.5, 64, 8.5), new Vec3(9.5, 63, 8.5), new Vec3(10.5, 62, 8.5), new Vec3(16.5, 62, 8.5)];
  for (let i = 1; i < steps.length; i++) {
    const n = i === steps.length - 1 ? 60 : 10; // the steps down half a second each, then on along the tunnel
    for (let k = 1; k <= n; k++) way.push(steps[i - 1]!.plus(steps[i]!.minus(steps[i - 1]!).scaled(k / n)));
  }
  const eyes: string[] = [];
  const inRock: string[] = [];
  for (const p of way) {
    entity.position = p;
    cam.step(0.05);
    if (cam.inside) eyes.push(`${p.x.toFixed(1)},${p.y.toFixed(1)}`);
    const look = (cam as any).target.p as Vec3;
    const b = world.getBlock(look.floored());
    if (b.boundingBox === 'block' && !b.transparent) inRock.push(`${p.x.toFixed(1)},${p.y.toFixed(1)}`);
  }
  assert.deepEqual(eyes, [], 'through the bot\'s eyes with the bot at');
  assert.deepEqual(inRock, [], 'looking at a point in the rock with the bot at');
});

/** Whether a picture from `eye` looking along yaw/pitch is nothing but rock close up: its middle and four corners (75 degrees high, 16:9) all on a face within 2.5 blocks, the bot not in it. */
function allRock(world: any, eye: Vec3, yaw: number, pitch: number, head: Vec3): boolean {
  const isRock = (b: any) => Boolean(b && b.boundingBox === 'block' && !b.transparent);
  // The first face drawn along a ray: from inside rock, the rock's own faces are culled until the ray is out in the air.
  const face = (dir: Vec3, len: number) => {
    let air = !isRock(world.getBlock(eye.floored()));
    for (let s = 0.02; s < len; s += 0.02) {
      const solid = isRock(world.getBlock(eye.plus(dir.scaled(s)).floored()));
      if (!solid) air = true;
      else if (air) return s;
    }
    return Infinity;
  };
  const fwd = new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
  const toHead = head.minus(eye);
  const d = toHead.norm();
  if (face(toHead.scaled(1 / d), d - 0.3) >= d - 0.3 && fwd.dot(toHead.scaled(1 / d)) > Math.cos(0.6)) return false;
  const right = new Vec3(Math.cos(yaw), 0, -Math.sin(yaw));
  const up = right.cross(fwd).scaled(-1);
  const t = Math.tan((75 / 2) * (Math.PI / 180)) * 0.85;
  return [[0, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]].every(([sx, sy]) => {
    const dir = fwd.plus(right.scaled(t * (16 / 9) * sx!)).plus(up.scaled(t * sy!));
    return face(dir.scaled(1 / dir.norm()), 2.5) < 2.5;
  });
}

test('steady camera: as the bot drops into a shaft it has dug, no picture is all rock and the picture does not spin', async () => {
  // A 1x1 shaft dug down from the top of the ground (top at y 64) to y 40, then a tunnel along x.
  // The bot walks up to it and goes down a block a second. The code before showed three pictures
  // of nothing but rock right after the bot went in, then turned the view 0.66 rad and 0.55 rad from
  // one picture to the next (as in recording 49, two pictures of nothing but netherrack).
  const open = (x: number, y: number, z: number) => (x === 0 && z === 0 && y >= 40) || (z === 0 && x >= 0 && x <= 20 && (y === 40 || y === 41));
  const blocks: Array<[number, number, number, string]> = [];
  for (let x = -30; x <= 30; x++) for (let y = 30; y <= 63; y++) for (let z = -30; z <= 30; z++) if (!open(x, y, z)) blocks.push([x, y, z, 'stone']);
  const world = await realWorld(blocks, 2);
  const entity = { position: new Vec3(-15.5, 64, 0.5), yaw: 0, pitch: 0 };
  const cam = new FollowCamera({ entity, world } as unknown as Bot, STEADY_CAMERA);
  for (let i = 0; i < 60; i++) cam.step(0.05);
  const way: Vec3[] = [];
  for (let x = -15.5; x < 0.5; x += 4.3 * 0.05) way.push(new Vec3(x, 64, 0.5));
  for (let y = 64; y > 40; y -= 0.05) way.push(new Vec3(0.5, y, 0.5));
  const rock: string[] = [];
  const turns: string[] = [];
  let last: Vec3 | undefined;
  way.forEach((p, i) => {
    entity.position = p;
    const r = cam.step(0.05);
    if (i % 10) return;
    if (allRock(world, r.eye, r.yaw, r.pitch, p.offset(0, 1.2, 0))) rock.push(`y ${p.y.toFixed(1)}`);
    const v = new Vec3(-Math.sin(r.yaw) * Math.cos(r.pitch), Math.sin(r.pitch), -Math.cos(r.yaw) * Math.cos(r.pitch));
    if (last && Math.acos(Math.max(-1, Math.min(1, v.dot(last)))) > 0.5) turns.push(`y ${p.y.toFixed(1)}`);
    last = v;
  });
  assert.deepEqual(rock, [], 'pictures of nothing but rock, the bot at');
  assert.deepEqual(turns, [], 'turns of more than 0.5 rad between pictures, the bot at');
});

test('steady camera: as the bot pillars up a shaft it digs and comes out by a tree, no picture is from its eyes or inside it', async () => {
  // Recording 51: the bot pillared up from y 37 to the grass (a block a second), seen in a cutaway
  // from the rock. Once it had dug through the grass there was sky over it, the camera could no
  // longer be in the rock, every spot round it was a tenth of a block from the shaft's walls, and it
  // went into the bot's eyes: five pictures of the inside of its head and shirt. Stone to y 59, dirt
  // to 62, grass at 63; an oak beside the shaft's top; the shaft dug as the bot climbs; then it walks off.
  const world = await realWorld([], 2);
  const set = (x: number, y: number, z: number, name: string) => world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[name].defaultState);
  for (let x = -24; x <= 24; x++)
    for (let z = -24; z <= 24; z++) for (let y = 30; y <= 63; y++) set(x, y, z, y <= 59 ? 'stone' : y <= 62 ? 'dirt' : 'grass_block');
  for (let y = 64; y <= 69; y++) set(2, y, 0, 'oak_log');
  for (let x = 0; x <= 4; x++) for (let z = -2; z <= 2; z++) for (let y = 67; y <= 70; y++) if (!(x === 2 && z === 0 && y <= 69)) set(x, y, z, 'oak_leaves');
  for (let y = 37; y <= 38; y++) set(0, y, 0, 'air');
  const entity = { position: new Vec3(0.5, 37, 0.5), yaw: 0, pitch: 0 };
  const cam = new FollowCamera({ entity, world } as unknown as Bot, STEADY_CAMERA);
  for (let i = 0; i < 100; i++) cam.step(0.05);
  const way: Vec3[] = [];
  for (let y = 37; y < 64; y++) for (let k = 0; k < 20; k++) way.push(new Vec3(0.5, y + k / 20, 0.5));
  for (let x = 0.5; x > -19.5; x -= 4.3 * 0.05) way.push(new Vec3(x, 64, 0.5));
  const eyes: string[] = [];
  const inBot: string[] = [];
  const rock: string[] = [];
  const turns: string[] = [];
  let last: Vec3 | undefined;
  way.forEach((p, i) => {
    if (Math.floor(p.y) + 2 <= 63) set(0, Math.floor(p.y) + 2, 0, 'air');
    entity.position = p;
    const r = cam.step(0.05);
    if (i % 10) return;
    const at = `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    if (cam.inside) eyes.push(at);
    if (Math.hypot(r.eye.x - p.x, r.eye.z - p.z) < 0.36 && r.eye.y > p.y && r.eye.y < p.y + 2) inBot.push(at);
    if (allRock(world, r.eye, r.yaw, r.pitch, p.offset(0, 1.2, 0))) rock.push(at);
    const v = new Vec3(-Math.sin(r.yaw) * Math.cos(r.pitch), Math.sin(r.pitch), -Math.cos(r.yaw) * Math.cos(r.pitch));
    if (last && Math.acos(Math.max(-1, Math.min(1, v.dot(last)))) > 0.5) turns.push(at);
    last = v;
  });
  assert.deepEqual(eyes, [], "pictures from the bot's eyes, the bot at");
  assert.deepEqual(inBot, [], 'pictures from inside the bot, the bot at');
  assert.deepEqual(rock, [], 'pictures of nothing but rock, the bot at');
  assert.deepEqual(turns, [], 'turns of more than 0.5 rad between pictures, the bot at');
});

test("the viewer's scripts are served with the world's full height (y -64 to 320), not 0 to 256", async () => {
  const { patchedViewerScript } = await import('../../src/viewer/index.js');
  const { readFileSync } = await import('node:fs');
  const { createRequire } = await import('node:module');
  const path = await import('node:path');
  const pub = path.join(path.dirname(createRequire(import.meta.url).resolve('prismarine-viewer/package.json')), 'public');
  const index = patchedViewerScript('index.js', readFileSync(path.join(pub, 'index.js'), 'utf8'));
  assert.ok(index.ok, 'the installed index.js has the two section loops');
  assert.equal(index.text.split('for(let i=-64;i<320;i+=16)').length - 1, 2);
  assert.ok(!index.text.includes('i<256;i+=16'));
  const worker = patchedViewerScript('worker.js', readFileSync(path.join(pub, 'worker.js'), 'utf8'));
  assert.ok(worker.ok, 'the installed worker.js has the two face checks and the section lookup');
  assert.ok(!/position\.y<0\)continue/.test(worker.text));
  assert.ok(worker.text.includes('l.sections[Math.floor((n-(l.minY||0))/16)]'));
  assert.ok(!/sections\[Math\.floor\([a-z]\/16\)\]/.test(worker.text), 'no section lookup that assumes y 0 is left');
  assert.ok(index.text.includes('o.on("sky",(t=>{u.scene.background&&u.scene.background.set(t)}))'), 'the sky colour follows the dimension');
  // A bundle that changed: served as it is.
  const other = patchedViewerScript('index.js', 'for(let j=0;j<256;j+=16){}');
  assert.deepEqual(other, { text: 'for(let j=0;j<256;j+=16){}', ok: false });
});

test('the sky is the fog colour of the dimension: dark red in the Nether, dark in the End, blue elsewhere', async () => {
  const { skyColour } = await import('../../src/viewer/index.js');
  assert.equal(skyColour('the_nether'), 0x330808);
  assert.equal(skyColour('minecraft:the_nether'), 0x330808);
  assert.equal(skyColour('the_end'), 0x14101a);
  assert.equal(skyColour('minecraft:the_end'), 0x14101a);
  assert.equal(skyColour('overworld'), 0xadd8e6);
  assert.equal(skyColour(undefined), 0xadd8e6);
});

test('steady camera: a bot shut in its walls is shown from outside them, the walls as glass (shell), until they come down', async () => {
  // Recording 72's bot camped 5 minutes in walls by a fortress, and the picture was the inside of a
  // wall from its eyes the whole time. Netherrack ground at y 63 under a netherrack roof at y 90 (rock
  // overhead, as in the Nether); cobblestone walls round the bot's two cells and over its head.
  const world = await realWorld([], 2);
  const set = (x: number, y: number, z: number, name: string) => world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[name].defaultState);
  for (let x = -24; x <= 24; x++) for (let z = -24; z <= 24; z++) (set(x, 63, z, 'netherrack'), set(x, 90, z, 'netherrack'));
  const walls: Vec3[] = [new Vec3(0, 66, 0)];
  for (const y of [64, 65]) for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) walls.push(new Vec3(x, y, z));
  for (const w of walls) set(w.x, w.y, w.z, 'cobblestone');
  const entity = { position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0 };
  const cam = new FollowCamera({ entity, world } as unknown as Bot, STEADY_CAMERA);
  for (let i = 0; i < 20; i++) cam.step(0.05);
  for (let i = 0; i < 100; i++) cam.step(0.05);
  const key = (v: Vec3) => `${v.x},${v.y},${v.z}`;
  assert.deepEqual(cam.shellCells().map(key).sort(), walls.map(key).sort(), 'the shell is the walls and the roof');
  assert.ok(cam.mode().includes('shell'), cam.mode());
  const r = cam.step(0.05);
  assert.ok(!cam.inside, 'not from its eyes');
  assert.ok(r.eye.distanceTo(entity.position.offset(0, 1.2, 0)) > 3, `outside the walls: ${r.eye}`);
  assert.equal(world.getBlock(r.eye.floored()).name, 'air', 'in the air, not in the walls');
  // A window opened at head height (to strike a mob through): the shell stays up, the window out of it.
  set(1, 65, 0, 'air');
  for (let i = 0; i < 80; i++) cam.step(0.05);
  assert.equal(cam.shellCells().length, walls.length - 1, 'shell kept with a window open');
  set(1, 65, 0, 'cobblestone');
  // The walls come down: the shell too, after SHELL_OFF.
  for (const w of walls) set(w.x, w.y, w.z, 'air');
  for (let i = 0; i < 40; i++) cam.step(0.05);
  assert.deepEqual(cam.shellCells(), []);
  assert.ok(!cam.mode().includes('shell'), cam.mode());
});

test('steady camera: no shell in a shaft open over the head, in a tunnel, or in leaves', async () => {
  const world = await realWorld([], 1);
  const set = (x: number, y: number, z: number, name: string) => world.setBlockStateId(new Vec3(x, y, z), mcData.blocksByName[name].defaultState);
  const fill = (name: string, open: (x: number, y: number, z: number) => boolean) => {
    for (let x = -6; x <= 6; x++) for (let z = -6; z <= 6; z++) for (let y = 60; y <= 70; y++) set(x, y, z, open(x, y, z) ? 'air' : name);
  };
  const run = () => {
    const entity = { position: new Vec3(0.5, 64, 0.5), yaw: 0, pitch: 0 };
    const cam = new FollowCamera({ entity, world } as unknown as Bot, STEADY_CAMERA);
    for (let i = 0; i < 100; i++) cam.step(0.05);
    return cam.shellCells().length;
  };
  // A 1x1 shaft dug up through stone, open over the bot's head.
  fill('stone', (x, y, z) => x === 0 && z === 0 && y >= 64);
  assert.equal(run(), 0, 'shaft');
  // A tunnel two high along x: open behind and ahead.
  fill('stone', (x, y, z) => z === 0 && (y === 64 || y === 65));
  assert.equal(run(), 0, 'tunnel');
  // Steps dug down along x: the bot on the lowest, the step behind it open at head height only.
  fill('stone', (x, y, z) => z === 0 && ((x === 0 && (y === 64 || y === 65)) || (x === -1 && (y === 65 || y === 66)) || (x === -2 && (y === 66 || y === 67))));
  assert.equal(run(), 0, 'steps down');
  // In its own pillar (a world saved after it filled the shaft): not shut in.
  fill('stone', () => false);
  assert.equal(run(), 0, 'inside rock');
  // Inside a crown of leaves.
  fill('oak_leaves', (x, y, z) => x === 0 && z === 0 && (y === 64 || y === 65));
  assert.equal(run(), 0, 'leaves');
  // And the same hole in stone with its roof: shut in.
  fill('stone', (x, y, z) => x === 0 && z === 0 && (y === 64 || y === 65));
  assert.ok(run() > 0, 'shut in');
});

test('the shell painter sends glass for cells new to the shell and the real block for cells that left it, once each', async () => {
  const { ShellPainter } = await import('../../src/viewer/index.js');
  const sent: string[] = [];
  const p = new ShellPainter((pos: Vec3, sid: number) => sent.push(`${pos.x},${pos.y},${pos.z}=${sid}`), 99, (pos: Vec3) => pos.y);
  const a = new Vec3(1, 64, 0), b = new Vec3(0, 66, 0), c = new Vec3(-1, 65, 0);
  assert.equal(p.paint([a, b]), 2);
  assert.equal(p.paint([a, b]), 0);
  assert.ok(p.has(new Vec3(1.5, 64.2, 0.7)));
  assert.equal(p.paint([b, c]), 2);
  assert.deepEqual(sent, ['1,64,0=99', '0,66,0=99', '-1,65,0=99', '1,64,0=64']);
  // A chunk column sent again: its cells are painted again.
  p.forget({ x: 0, z: 0 });
  assert.equal(p.paint([b, c]), 1, 'only b is in chunk 0,0 (c is in chunk -1,0)');
  assert.equal(p.paint([]), 2);
});
