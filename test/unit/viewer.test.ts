import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Bot } from 'mineflayer';
import { createRequire } from 'node:module';
import { Vec3 } from 'vec3';
import { FollowCamera } from '../../src/viewer/index.js';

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

test('the follow camera swings round slowly towards the direction of travel', () => {
  const { bot, entity } = fakeBot(0);
  const cam = new FollowCamera(bot);
  cam.step();
  // Walk west (-x) at 5 blocks a second: the camera heading turns towards π/2, at most 0.6 rad/s.
  for (let i = 0; i < 20; i++) {
    entity.position = entity.position.offset(-0.25, 0, 0);
    cam.step();
  }
  assert.ok(cam.heading > 0.5 && cam.heading < 0.65, `after 1 s the heading moved about 0.6 rad, got ${cam.heading}`);
  for (let i = 0; i < 100; i++) {
    entity.position = entity.position.offset(-0.25, 0, 0);
    cam.step();
  }
  assert.ok(near(cam.heading, Math.PI / 2, 1e-3), `then it settles behind the bot, got ${cam.heading}`);
  const { eye, yaw } = cam.step();
  assert.ok(eye.x > entity.position.x + 5, 'camera east of a bot walking west');
  assert.ok(near(yaw, Math.PI / 2, 0.05), `camera looks west, got ${yaw}`);
});


test('leaves behind the bot pull the camera in front of them (real prismarine-world raycast)', async () => {
  const { bot, entity } = botIn(await realWorld(wall(3, 'oak_leaves')));
  const { eye } = new FollowCamera(bot).step();
  assert.ok(eye.z < 8 + 3, `camera in front of the leaves at z=11, got z=${eye.z.toFixed(2)}`);
  assert.ok(eye.z > entity.position.z + 1, 'still behind the bot');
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
