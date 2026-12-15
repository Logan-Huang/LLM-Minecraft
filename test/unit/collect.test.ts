import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import collectBlockPkg from 'mineflayer-collectblock';
import { collectOn, dropStaleCollect } from '../../src/bot/collect.js';

// mineflayer-collectblock's own class, without its constructor (that wants a whole bot for its
// pathfinder moves): the task's list of targets and cancelTask are what matter here.
function fakeBot() {
  const bot = new EventEmitter() as EventEmitter & { collectBlock: { targets: { empty: boolean; appendTarget(t: unknown): void }; cancelTask(): Promise<void> }; pathfinder: { stops: number; stop(): void }; entity: { position: { distanceTo(): number } } };
  bot.pathfinder = { stops: 0, stop() { this.stops++; } };
  bot.entity = { position: { distanceTo: () => 1 } };
  const cb = Object.create(collectBlockPkg.CollectBlock.prototype);
  cb.bot = bot;
  bot.collectBlock = cb;
  return bot;
}

test('a collect waiting on a drop is dropped: cancelTask no longer hangs (recording 71, five minutes of "no plan yet")', async () => {
  const bot = fakeBot();
  // The plugin's Targets class, as it is in the module.
  const { Targets } = await import('mineflayer-collectblock/lib/Targets.js');
  bot.collectBlock.targets = new Targets(bot as never);
  assert.equal(dropStaleCollect(bot as never), false, 'nothing on: nothing to drop');
  // A task still on: an item drop it walked to and waits to pick up.
  const old = bot.collectBlock.targets;
  old.appendTarget({ position: { x: 0, y: 0, z: 0 } });
  assert.equal(collectOn(bot as never), true);
  // What collect() does first: stop the pathfinder and wait for the task to end. It does not end.
  let released = false;
  const waiting = bot.collectBlock.cancelTask().then(() => (released = true));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(released, false, 'cancelTask waits on a task that waits on a drop');
  assert.equal(bot.pathfinder.stops, 1);
  // Dropped: the waiter is let go, the old list is empty, and a new one is in its place.
  assert.equal(dropStaleCollect(bot as never), true);
  await waiting;
  assert.equal(released, true);
  assert.equal(old.empty, true);
  assert.notEqual(bot.collectBlock.targets, old);
  assert.equal(bot.collectBlock.targets.empty, true);
  assert.equal(collectOn(bot as never), false);
  // The next collect's cancelTask returns at once.
  await bot.collectBlock.cancelTask();
  assert.equal(bot.listenerCount('collectBlock_finished'), 0);
  assert.equal(dropStaleCollect(bot as never), false);
});

test('a bot with no collectBlock plugin: nothing to drop', () => {
  assert.equal(dropStaleCollect(new EventEmitter() as never), false);
  assert.equal(collectOn(new EventEmitter() as never), false);
});
