import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { haltBot } from '../../src/bot/halt.js';

/** A bot on flat ground, just stopped by a walk that pressed the jump key in its last tick. */
function fakeBot(opts: { onGround: boolean; moving: boolean }) {
  const controls: Record<string, boolean> = { forward: true, jump: true, sprint: false };
  const bot = {
    entity: { position: new Vec3(0.5, 64, 0.5), onGround: opts.onGround, velocity: new Vec3(0.2, opts.onGround ? 0 : 0.3, 0) },
    jumpQueued: true,
    usingHeldItem: false,
    inventory: { slots: [] as unknown[] },
    pathfinder: { isMoving: () => opts.moving, stop() {}, setGoal() {}, goal: null, movements: { maxDropDown: 3 } },
    pvp: { forceStop() {} },
    stopDigging() {},
    deactivateItem() {},
    blockAt: (p: Vec3) => ({ position: p, name: p.y < 64 ? 'stone' : 'air', boundingBox: p.y < 64 ? 'block' : 'empty' }),
    getControlState: (c: string) => Boolean(controls[c]),
    setControlState: (c: string, v: boolean) => {
      controls[c] = v;
    },
    clearControlStates: () => {
      for (const k of Object.keys(controls)) controls[k] = false;
    },
  };
  return { bot, controls };
}

test('haltBot: a jump queued by the walk in the tick before the stop is dropped (on the ground)', () => {
  const { bot, controls } = fakeBot({ onGround: true, moving: true });
  haltBot(bot as unknown as Bot);
  assert.equal(bot.jumpQueued, false);
  assert.equal(controls.jump, false);
  assert.equal(controls.forward, false);
});

test('haltBot: a jump already in the air is carried on to its landing (the queued flag left as it is)', async () => {
  const { bot, controls } = fakeBot({ onGround: false, moving: true });
  haltBot(bot as unknown as Bot);
  assert.equal(controls.forward, true, 'kept going forward until it lands');
  assert.equal(bot.jumpQueued, true);
  bot.entity.onGround = true;
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(controls.forward, false);
});
