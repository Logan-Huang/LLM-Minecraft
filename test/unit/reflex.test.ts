import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ControlLock } from '../../src/agent/control.js';
import { buildSystemPrompt, buildTurnPrompt } from '../../src/agent/prompts.js';
import { loadConfig } from '../../src/config.js';
import { CURRICULUM } from '../../src/goals/curriculum.js';
import { classify } from '../../src/reflex/senses.js';
import { BASE_SKILLS } from '../../src/skills/base.js';

test('control lock hands over in request order and reports its owner', async () => {
  const lock = new ControlLock();
  const order: string[] = [];
  const releaseAction = await lock.acquire('action');
  assert.equal(lock.isFree(), false);
  assert.equal(lock.owner, 'action');
  const reflex = lock.acquire('reflex:fight').then((r) => {
    order.push('reflex');
    return r;
  });
  const observe = lock.acquire('observe').then((r) => {
    order.push('observe');
    return r;
  });
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(order, []);
  releaseAction();
  releaseAction(); // a second release is a no-op, not a double hand-over
  const releaseReflex = await reflex;
  assert.equal(lock.owner, 'reflex:fight');
  assert.deepEqual(order, ['reflex']);
  releaseReflex();
  (await observe)();
  assert.deepEqual(order, ['reflex', 'observe']);
  assert.equal(lock.isFree(), true);
  assert.equal(lock.owner, '');
});

test('an action stopped by a reflex shows as INTERRUPTED, without the failure details', () => {
  const prompt = buildTurnPrompt({
    milestone: CURRICULUM[0]!,
    milestoneNumber: 1,
    milestoneTotal: 4,
    snapshot: 'Position: x=0 y=64 z=0',
    recent: [
      {
        turn: 3,
        subgoal: 'collect logs',
        ok: false,
        interrupted: true,
        durationMs: 4200,
        error: 'ActionAbortedError: Interrupted by reflex: zombie 4 blocks away',
        inventoryDelta: '+1 oak_log',
      },
    ],
    skills: BASE_SKILLS,
    events: ['Reflex: Fought a zombie with stone_sword: killed a zombie (lost 2 health, health 18/20).'],
  });
  assert.ok(prompt.includes('INTERRUPTED after 4.2s → Interrupted by reflex: zombie 4 blocks away'));
  assert.ok(!prompt.includes('LAST ACTION FAILED'));
  assert.ok(prompt.includes('Reflex: Fought a zombie'));
  assert.ok(buildSystemPrompt({ mcVersion: '26.1', actionTimeoutSec: 60 }).includes('# Reflexes'));
});

test('--no-reflexes turns the reflexes off; they are on by default', () => {
  assert.equal(loadConfig([], {}).reflexes, true);
  assert.equal(loadConfig(['--no-reflexes'], {}).reflexes, false);
});

test('threat classes', () => {
  assert.equal(classify('zombie'), 'melee');
  assert.equal(classify('skeleton'), 'ranged');
  assert.equal(classify('creeper'), 'explosive');
  assert.equal(classify('warden'), 'avoid');
});
