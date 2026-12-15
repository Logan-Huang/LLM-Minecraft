import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { allowDropDig, dropIfDug, installDigGuard } from '../../src/bot/digGuard.js';

/** A bot on a one-wide netherrack bridge at y 60 with ground 10 blocks down, whose dig records what it dug. */
function bridgeBot() {
  const blockAt = (p: Vec3) => {
    const solid = (p.x === 0 && p.z === 0 && p.y === 60) || p.y <= 50;
    return { name: solid ? 'netherrack' : 'air', boundingBox: solid ? 'block' : 'empty', position: p };
  };
  const dug: string[] = [];
  const bot = {
    entity: { position: new Vec3(0.5, 61, 0.5) },
    blockAt,
    dig: async (b: { position: Vec3 }) => {
      dug.push(`${b.position.x},${b.position.y},${b.position.z}`);
    },
  };
  installDigGuard(bot as never);
  return { bot, dug, blockAt };
}

test('dropIfDug: the bridge block under the feet is a 10-block drop', () => {
  const { blockAt } = bridgeBot();
  assert.equal(dropIfDug(blockAt, new Vec3(0.5, 61, 0.5), new Vec3(0, 60, 0)), 10);
  assert.equal(dropIfDug(blockAt, new Vec3(0.5, 61, 0.5), new Vec3(1, 60, 0)), 0);
});

test('the dig guard turns down the floor over a drop unless that drop was allowed, and only that block', async () => {
  const { bot, dug } = bridgeBot();
  const floor = { position: new Vec3(0, 60, 0), name: 'netherrack' };
  await assert.rejects(bot.dig(floor as never), /Not digging the netherrack the bot stands on: a drop of 10 blocks/);
  allowDropDig(bot, new Vec3(1, 60, 0));
  await assert.rejects(bot.dig(floor as never), /Not digging/);
  allowDropDig(bot, new Vec3(0, 60, 0));
  await bot.dig(floor as never);
  assert.deepEqual(dug, ['0,60,0']);
  allowDropDig(bot);
  await assert.rejects(bot.dig(floor as never), /Not digging/);
  allowDropDig(bot, new Vec3(0, 60, 0), -1);
  await assert.rejects(bot.dig(floor as never), /Not digging/, 'an allowance past its time');
});
