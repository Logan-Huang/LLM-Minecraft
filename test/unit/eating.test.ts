import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eatHeld, emptyBite, SHORT_BITE_MS } from '../../src/bot/eating.js';

// A bot whose bites are scripted: each entry is how long consume() takes, whether a piece goes down, and
// what is in hand after it (another job's sword coming back).
function fakeBot(bites: { ms: number; eats: boolean; handAfter?: string }[], opts: { held?: string; heldAfter?: number; noEquip?: boolean } = {}) {
  let clock = 0;
  let slept = 0;
  const items = [{ name: 'cooked_mutton', count: 5 }];
  const bot = {
    food: 17,
    heldItem: { name: opts.held ?? 'cooked_mutton' } as { name: string },
    inventory: { items: () => items },
    consumes: 0,
    equips: 0,
    async consume() {
      const b = bites[bot.consumes++];
      clock += b.ms;
      if (b.eats) {
        bot.food = Math.min(20, bot.food + 6);
        items[0].count--;
      }
      if (b.handAfter) bot.heldItem = { name: b.handAfter };
    },
    async equip(item: { name: string }) {
      bot.equips++;
      if (!opts.noEquip) bot.heldItem = { name: item.name };
    },
  };
  const hooks = {
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
      slept += ms;
      if (opts.heldAfter !== undefined && slept >= opts.heldAfter) bot.heldItem = { name: 'cooked_mutton' };
    },
    wrap: <T>(p: Promise<T>) => p,
  };
  return { bot, hooks, food: { name: 'cooked_mutton' } };
}

test('a bite that ends at once with nothing eaten is bitten again (recording 56, "food 17 → 17")', async () => {
  const { bot, hooks, food } = fakeBot([
    { ms: 5, eats: false },
    { ms: 1600, eats: true },
  ]);
  assert.equal(await eatHeld(bot as never, food as never, hooks), true);
  assert.equal(bot.consumes, 2);
  assert.equal(bot.food, 20);
});

test('food put back in hand when another job swapped the sword in during the bite, then bitten again', async () => {
  const { bot, hooks, food } = fakeBot([
    { ms: 300, eats: false, handAfter: 'diamond_sword' },
    { ms: 1600, eats: true },
  ]);
  assert.equal(await eatHeld(bot as never, food as never, hooks), true);
  assert.equal(bot.equips, 1);
  assert.equal(bot.consumes, 2);
});

test('a whole bite is not bitten twice', async () => {
  const { bot, hooks, food } = fakeBot([
    { ms: 1600, eats: true },
    { ms: 1600, eats: true },
  ]);
  assert.equal(await eatHeld(bot as never, food as never, hooks), true);
  assert.equal(bot.consumes, 1);
});

test('two empty bites give up, and a whole bite that ate nothing is not tried again', async () => {
  const twice = fakeBot([
    { ms: 5, eats: false },
    { ms: 5, eats: false },
    { ms: 1600, eats: true },
  ]);
  assert.equal(await eatHeld(twice.bot as never, twice.food as never, twice.hooks), false);
  assert.equal(twice.bot.consumes, 2);
  const long = fakeBot([
    { ms: 1600, eats: false },
    { ms: 1600, eats: true },
  ]);
  assert.equal(await eatHeld(long.bot as never, long.food as never, long.hooks), false);
  assert.equal(long.bot.consumes, 1);
});

test('waits for the food to be in hand before the bite', async () => {
  const late = fakeBot([{ ms: 1600, eats: true }], { held: 'diamond_sword', heldAfter: 150 });
  assert.equal(await eatHeld(late.bot as never, late.food as never, late.hooks), true);
  const never = fakeBot([{ ms: 1600, eats: true }], { held: 'diamond_sword', noEquip: true });
  assert.equal(await eatHeld(never.bot as never, never.food as never, never.hooks), false);
  assert.equal(never.bot.consumes, 0);
});

test('no bite on an empty hand: the last piece was already eaten when the meal was picked (recording 71)', async () => {
  const gone = fakeBot([{ ms: 1600, eats: true }]);
  const sleep = gone.hooks.sleep;
  // The slot update emptying the hand lands during the wait before the bite.
  gone.hooks.sleep = async (ms: number) => {
    await sleep(ms);
    if (ms === 100) gone.bot.heldItem = null as never;
  };
  assert.equal(await eatHeld(gone.bot as never, gone.food as never, gone.hooks), false);
  assert.equal(gone.bot.consumes, 0);
});

test('emptyBite: only a short bite that changed nothing', () => {
  assert.equal(emptyBite(10, 17, 17, 5, 5), true);
  assert.equal(emptyBite(SHORT_BITE_MS, 17, 17, 5, 5), false);
  assert.equal(emptyBite(10, 17, 20, 5, 4), false);
  assert.equal(emptyBite(10, 20, 20, 5, 4), false);
});
