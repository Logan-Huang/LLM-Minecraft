import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { FollowCamera, STEADY_CAMERA } from '../../src/viewer/index.js';

const require = createRequire(import.meta.url);
const VERSION = '1.21.4';
const mcData = require('minecraft-data')(VERSION);
const World = require('prismarine-world')(VERSION);
const Chunk = require('prismarine-chunk')(VERSION);

/** A real prismarine world (what bot.world is), 3x3 chunks of air around 0,0, with the given blocks. */
async function realWorld(blocks: Array<[number, number, number, string]>) {
  const world = new World(null);
  for (let cx = -1; cx <= 1; cx++)
    for (let cz = -1; cz <= 1; cz++) await world.setColumn(cx, cz, new Chunk({ minY: -64, worldHeight: 384 }));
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

test('rock behind the bot does not: from inside rock the viewer shows a cutaway', async () => {
  const { bot } = botIn(await realWorld(wall(3, 'stone')));
  const { eye } = new FollowCamera(bot).step();
  const target = new Vec3(8.5, 65.2, 8.5);
  assert.ok(near(eye.distanceTo(target), Math.hypot(7, 3.5), 1e-6), `full distance, got ${eye.distanceTo(target).toFixed(2)}`);
});

test('inside a tree crown, the camera looks through the bot\'s eyes, and backs out once there is room', async () => {
  const box: Array<[number, number, number, string]> = [];
  for (let x = 7; x <= 10; x++) for (let y = 63; y <= 67; y++) for (let z = 7; z <= 10; z++) if (x < 8 || x > 8 || z < 8 || z > 8 || y < 64 || y > 65) box.push([x, y, z, 'oak_leaves']);
  const world = await realWorld(box);
  const { bot, entity } = botIn(world);
  const cam = new FollowCamera(bot);
  let r = cam.step();
  assert.equal(cam.inside, true);
  assert.ok(near(r.eye.y, 64 + 1.62) && near(r.eye.x, 8.5) && near(r.yaw, 0), 'eye position and the bot\'s yaw');
  assert.ok(near(r.pitch, -0.6), `pitch limited to -0.6 while it digs down, got ${r.pitch}`);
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
  // A bundle that changed: served as it is.
  const other = patchedViewerScript('index.js', 'for(let j=0;j<256;j+=16){}');
  assert.deepEqual(other, { text: 'for(let j=0;j<256;j+=16){}', ok: false });
});
