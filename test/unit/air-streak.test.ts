import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AIR_STOPS_BEFORE_RETHINK, airStreak } from '../../src/agent/loop.js';

const air = (subgoal: string) => ({ subgoal, interrupted: true, error: 'ActionAbortedError: Interrupted by reflex: running out of air (6/20)' });
const low = (subgoal: string) => ({ subgoal, interrupted: true, error: 'ActionAbortedError: Interrupted by reflex: running low on air (9/20), 5 blocks of swimming from the nearest air' });

test('the same work hauled up for air time after time counts as failing (recording 57)', () => {
  let streak = { subgoal: '', errors: [] as string[] };
  let rethink: { subgoal: string; errors: string[] } | undefined;
  for (let i = 0; i < AIR_STOPS_BEFORE_RETHINK; i++) {
    const r = airStreak(streak, i % 2 ? low('iron sword') : air('iron sword'));
    streak = r.streak;
    rethink = r.rethink;
    if (i < AIR_STOPS_BEFORE_RETHINK - 1) assert.equal(rethink, undefined, `no rethink after ${i + 1}`);
  }
  assert.equal(rethink?.subgoal, 'iron sword');
  assert.equal(rethink?.errors.length, AIR_STOPS_BEFORE_RETHINK);
  assert.deepEqual(streak, { subgoal: '', errors: [] }, 'starts again after the rethink');
});

test('other reflex stops neither count nor break the air streak; a finished action breaks it', () => {
  let s = airStreak({ subgoal: '', errors: [] }, air('iron sword')).streak;
  s = airStreak(s, air('iron sword')).streak;
  const zombie = airStreak(s, { subgoal: 'iron sword', interrupted: true, error: 'ActionAbortedError: Interrupted by reflex: zombie 3 blocks away' });
  assert.equal(zombie.streak.errors.length, 2);
  assert.equal(zombie.rethink, undefined);
  const done = airStreak(zombie.streak, { subgoal: 'iron sword', interrupted: false, error: 'Error: iron ingots so far: 1 of 2' });
  assert.deepEqual(done.streak, { subgoal: '', errors: [] });
});

test('air stops on other work start the count again', () => {
  let s = airStreak({ subgoal: '', errors: [] }, air('iron sword')).streak;
  s = airStreak(s, air('iron sword')).streak;
  s = airStreak(s, air('iron sword')).streak;
  const other = airStreak(s, air('water bucket'));
  assert.equal(other.rethink, undefined);
  assert.deepEqual(other.streak.subgoal, 'water bucket');
  assert.equal(other.streak.errors.length, 1);
});
