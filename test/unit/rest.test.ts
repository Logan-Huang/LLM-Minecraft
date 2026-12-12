import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restUp } from '../../src/skills/survival.js';
import type { SkillContext } from '../../src/skills/types.js';

/** A bot whose health and fire follow the clock from the start of the rest. */
function resting(health: (s: number) => number, alight: (s: number) => boolean): SkillContext {
  const t0 = Date.now();
  const s = () => (Date.now() - t0) / 1000;
  const bot = {
    get health() {
      return health(s());
    },
    food: 20,
    entities: {},
    entity: {
      position: { distanceTo: () => 99 },
      get metadata() {
        return { 0: alight(s()) ? 1 : 0 };
      },
    },
  };
  return { bot: bot as never, mcData: {} as never, signal: new AbortController().signal, deadline: Date.now() + 60_000, log: () => {} };
}

test('restUp stops when something keeps hurting it where it rests', async () => {
  const r = await restUp(resting((s) => 14 - s, () => false), 18, 20);
  assert.match(r, /hurt while resting \(health 14 → 1[01]\)/);
});

test('restUp sits out the fire it was alight with when it began', async () => {
  // Alight for 3 s (14 → 11), then out, and health comes back.
  const r = await restUp(resting((s) => (s < 3 ? 14 - s : 18), (s) => s < 3), 18, 20);
  assert.match(r, /^Rested: health 14 → 18\/20$/);
});
