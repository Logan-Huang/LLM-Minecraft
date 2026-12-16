import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GoalXZOverSea } from '../../src/skills/endgame.js';

type Node = Parameters<GoalXZOverSea['heuristic']>[0];
const guess = (g: GoalXZOverSea, y: number) => g.heuristic({ x: 50, y, z: 0 } as unknown as Node);

test('Nether walk goal: no higher than it must climb, and lower when the place is well below (recording 80)', () => {
  // Recording 80's walk back to its portal at y 45 from y 65: its walks built it up to y 111 and on
  // through the rock near the roof, where its pickaxes wore out. Set off at y 65 for a place at y 45:
  // over y 73 each block counts 2 more, over y 61 half a block more.
  const g = new GoalXZOverSea(0, 0, 73, 61);
  assert.equal(guess(g, 61), guess(g, 45));
  assert.equal(guess(g, 73) - guess(g, 61), 6);
  assert.equal(guess(g, 111) - guess(g, 61), 38 * 2 + 50 * 0.5);
  // Under the lava sea's top (y 31) each block still counts 2 more.
  assert.equal(guess(g, 28) - guess(g, 31), 6);
  // With neither given, height over the sea costs nothing, as before.
  const old = new GoalXZOverSea(0, 0);
  assert.equal(guess(old, 111), guess(old, 45));
  assert.equal(guess(old, 28) - guess(old, 31), 6);
});
