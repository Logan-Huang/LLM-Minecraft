import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { Vec3 } from 'vec3';
import type { Bot } from 'mineflayer';
import { coolSpot, hotFloor } from '../../src/reflex/behaviours.js';

type Cell = { name: string; boundingBox: 'block' | 'empty' };
const block = (name: string): Cell => ({ name, boundingBox: 'block' });

/** A bot standing at `pos` among the given blocks (keyed "x,y,z"); everything else is air. */
function botAt(pos: Vec3, cells: Record<string, Cell>) {
  const blockAt = (p: Vec3) => {
    const c = cells[`${p.x},${p.y},${p.z}`] ?? { name: 'air', boundingBox: 'empty' };
    return { ...c, position: p };
  };
  return { entity: { position: pos }, blockAt } as unknown as Bot;
}

/** A floor of netherrack at y 4 from -4 to 4, with the given cells changed. */
function floor(changes: Record<string, Cell> = {}): Record<string, Cell> {
  const cells: Record<string, Cell> = {};
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) cells[`${x},4,${z}`] = block('netherrack');
  return { ...cells, ...changes };
}

test('hotFloor: magma or a campfire under the bot, not netherrack beside it', () => {
  const at = new Vec3(0.5, 5, 0.5);
  assert.equal(hotFloor(botAt(at, floor())), undefined);
  assert.equal(hotFloor(botAt(at, floor({ '0,4,0': block('magma_block') })))?.name, 'magma_block');
  assert.equal(hotFloor(botAt(at, floor({ '1,4,0': block('magma_block') }))), undefined, 'magma next to it');
  // A campfire is a slab-high block: the bot stands at y 4.4375 on one in cell y 4.
  assert.equal(hotFloor(botAt(new Vec3(0.5, 4.4375, 0.5), { '0,4,0': block('campfire') }))?.name, 'campfire');
});

test('hotFloor: over an edge, the magma under a corner of the box counts', () => {
  // The middle of the bot is over air at x 0; its box reaches over the magma at x 1.
  const cells = floor({ '0,4,0': { name: 'air', boundingBox: 'empty' }, '1,4,0': block('magma_block') });
  assert.equal(hotFloor(botAt(new Vec3(0.85, 5, 0.5), cells))?.name, 'magma_block');
  // A solid cool block under the middle wins: that is what the bot stands on.
  assert.equal(hotFloor(botAt(new Vec3(0.85, 5, 0.5), floor({ '1,4,0': block('magma_block') }))), undefined);
});

test('coolSpot: the nearest cell off the magma, not one beside lava', () => {
  const at = new Vec3(0.5, 5, 0.5);
  // A 3x3 magma patch: the nearest cool cells are two blocks off.
  const patch: Record<string, Cell> = {};
  for (let x = -1; x <= 1; x++) for (let z = -1; z <= 1; z++) patch[`${x},4,${z}`] = block('magma_block');
  const spot = coolSpot(botAt(at, floor(patch)));
  assert.ok(spot);
  assert.equal(spot!.y, 5);
  assert.equal(Math.max(Math.abs(spot!.x), Math.abs(spot!.z)), 2);
  assert.equal(Math.min(Math.abs(spot!.x), Math.abs(spot!.z)), 0, 'straight off, not a corner');
  // Lava beside the four straight cells: a corner instead.
  const lava: Record<string, Cell> = { ...patch };
  for (const [x, z] of [[3, 0], [-3, 0], [0, 3], [0, -3]]) lava[`${x},5,${z}`] = block('lava');
  const away = coolSpot(botAt(at, floor(lava)))!;
  assert.ok(away);
  assert.ok(!(Math.abs(away.x) === 2 && away.z === 0) && !(Math.abs(away.z) === 2 && away.x === 0), `got ${away}`);
  // All magma: nowhere to go.
  const all: Record<string, Cell> = {};
  for (let x = -4; x <= 4; x++) for (let z = -4; z <= 4; z++) all[`${x},4,${z}`] = block('magma_block');
  assert.equal(coolSpot(botAt(at, all)), undefined);
});

test('crouchForHeat: crouches on magma, holds the crouch while still, stands up to move or off it (recording 71)', async () => {
  const { crouchForHeat, crouchedForHeat, standUp } = await import('../../src/bot/heat.js');
  const make = (cells: Record<string, Cell>) => {
    const bot = Object.assign(new EventEmitter(), botAt(new Vec3(0.5, 5, 0.5), cells) as object) as unknown as Bot & EventEmitter;
    const keys: Record<string, boolean> = {};
    Object.assign(bot, {
      getControlState: (k: string) => Boolean(keys[k]),
      setControlState: (k: string, v: boolean) => (keys[k] = v),
      clearControlStates: () => Object.keys(keys).forEach((k) => (keys[k] = false)),
    });
    return { bot, keys };
  };
  // Not on a hot floor: nothing.
  const cool = make(floor());
  assert.equal(crouchForHeat(cool.bot), false);
  assert.equal(cool.keys.sneak, undefined);
  // On magma: crouched, and held through ticks standing still.
  const hot = make(floor({ '0,4,0': block('magma_block') }));
  assert.equal(crouchForHeat(hot.bot), true);
  assert.equal(hot.keys.sneak, true);
  hot.bot.emit('physicsTick');
  assert.equal(hot.keys.sneak, true);
  // Lifted a little off the block for a tick (a burn that landed first): still crouched.
  (hot.bot.entity as { position: Vec3 }).position = new Vec3(0.5, 5.3, 0.5);
  hot.bot.emit('physicsTick');
  assert.equal(hot.keys.sneak, true);
  (hot.bot.entity as { position: Vec3 }).position = new Vec3(0.5, 5, 0.5);
  // The pathfinder lets go of every key when it starts over: all but the crouch.
  hot.keys.jump = true;
  hot.bot.clearControlStates();
  assert.equal(hot.keys.sneak, true);
  assert.equal(hot.keys.jump, false);
  // Let go of by other code: pressed again at the next tick.
  hot.keys.sneak = false;
  hot.bot.emit('physicsTick');
  assert.equal(hot.keys.sneak, true);
  assert.equal(crouchForHeat(hot.bot), false, 'already crouching');
  // A key to move: up again, and the watch is gone.
  hot.keys.forward = true;
  hot.bot.emit('physicsTick');
  assert.equal(hot.keys.sneak, false);
  assert.equal(crouchedForHeat(hot.bot), false);
  assert.equal(hot.bot.listenerCount('physicsTick'), 0);
  hot.keys.sneak = true;
  hot.bot.clearControlStates();
  assert.equal(hot.keys.sneak, false, 'letting go of every key is as before');
  // Crouching for another reason (a pillar's edge): left alone.
  const other = make(floor({ '0,4,0': block('magma_block') }));
  other.keys.sneak = true;
  assert.equal(crouchForHeat(other.bot), false);
  standUp(other.bot);
  assert.equal(other.keys.sneak, true);
  // Off the hot block: up again.
  const off = make(floor({ '0,4,0': block('magma_block') }));
  crouchForHeat(off.bot);
  (off.bot.entity as { position: Vec3 }).position = new Vec3(2.5, 5, 0.5);
  off.bot.emit('physicsTick');
  assert.equal(off.keys.sneak, false);
});
