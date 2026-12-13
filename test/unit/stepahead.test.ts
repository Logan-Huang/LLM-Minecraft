import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import { stepAhead } from '../../src/skills/progression.js';

/**
 * A bot that walks 0.2 blocks a tick the way it faces while forward is held (mineflayer's yaw: 0
 * faces north, -z), unless `blocked`.
 */
function walker(at: Vec3, blocked = false) {
  const controls: Record<string, boolean> = {};
  const bot = {
    entity: { position: at.clone(), yaw: 0, pitch: 0 },
    pathfinder: { setGoal: () => {} },
    setControlState: (k: string, v: boolean) => (controls[k] = v),
    look: async (yaw: number) => {
      bot.entity.yaw = yaw;
    },
  };
  const timer = setInterval(() => {
    if (!controls.forward || blocked) return;
    const p = bot.entity.position;
    bot.entity.position = p.offset(-Math.sin(bot.entity.yaw) * 0.2, 0, -Math.cos(bot.entity.yaw) * 0.2);
  }, 20);
  return { bot, controls, stop: () => clearInterval(timer) };
}

const ctx = (bot: unknown) => ({ bot, signal: new AbortController().signal, deadline: Date.now() + 60_000 }) as never;

test('stepAhead: walks straight into the block ahead and lets go of forward', async () => {
  const w = walker(new Vec3(10.5, 64, 10.5));
  try {
    assert.equal(await stepAhead(ctx(w.bot), new Vec3(11, 64, 10)), true);
    const p = w.bot.entity.position;
    assert.equal(Math.floor(p.x), 11);
    assert.equal(Math.floor(p.z), 10);
    assert.equal(w.controls.forward, false);
  } finally {
    w.stop();
  }
});

test('stepAhead: false when it gets nowhere, for the caller to walk it', async () => {
  const w = walker(new Vec3(10.5, 64, 10.5), true);
  try {
    assert.equal(await stepAhead(ctx(w.bot), new Vec3(10, 64, 9), 300), false);
    assert.equal(w.controls.forward, false);
  } finally {
    w.stop();
  }
});
