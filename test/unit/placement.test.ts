import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { blockedByEntity, findPlacementSpots } from '../../src/skills/helpers.js';
import type { SkillContext } from '../../src/skills/types.js';

/** Stone everywhere but a 1x2 tunnel along x at z 0 (feet y 64); the bot stands in it at `x`. */
function tunnelBot(x: number, mobs: Array<{ name: string; position: Vec3; width: number; height: number }> = []) {
  const blockAt = (p: Vec3) => {
    const air = p.z === 0 && (p.y === 64 || p.y === 65) && Math.abs(p.x) <= 6;
    return air ? { name: 'air', boundingBox: 'empty', position: p } : { name: 'stone', boundingBox: 'block', position: p };
  };
  const self = { name: 'player', position: new Vec3(x, 64, 0.5), width: 0.6, height: 1.8 };
  const entities: Record<number, unknown> = { 1: self };
  mobs.forEach((m, i) => (entities[i + 2] = m));
  const bot = { entity: self, entities, blockAt } as unknown as Bot;
  return { bot, ctx: { bot } as unknown as SkillContext };
}

test('placement spots skip the cell the bot leans into, and cells with a mob in them', () => {
  // In the middle of its block: the cells either side along the tunnel are free.
  const mid = tunnelBot(0.5);
  assert.deepEqual(findPlacementSpots(mid.ctx).slice(0, 2).map((p) => p.x).sort(), [-1, 1]);
  // At x 0.8 its body (0.6 wide) reaches into x 1: the server refuses a block there.
  const off = tunnelBot(0.8);
  assert.ok(blockedByEntity(off.bot, new Vec3(1, 64, 0)));
  assert.ok(!findPlacementSpots(off.ctx).some((p) => p.x === 1));
  assert.equal(findPlacementSpots(off.ctx)[0]!.x, -1);
  // A zombie standing at x -1.5: not there either. A dropped item doesn't count.
  const zombie = tunnelBot(0.5, [
    { name: 'zombie', position: new Vec3(-1.5, 64, 0.5), width: 0.6, height: 1.95 },
    { name: 'item', position: new Vec3(1.5, 64, 0.5), width: 0.25, height: 0.25 },
  ]);
  assert.equal(blockedByEntity(zombie.bot, new Vec3(-2, 64, 0))?.name, 'zombie');
  assert.equal(blockedByEntity(zombie.bot, new Vec3(1, 64, 0)), undefined);
  assert.deepEqual(findPlacementSpots(zombie.ctx).map((p) => p.x).sort(), [-1, 1, 2]);
});
