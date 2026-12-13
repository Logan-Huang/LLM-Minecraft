// Code left running after its action was stopped must not act on the bot. A timeout or a reflex
// stops an action by aborting its signal, and the runner returns at once, but JavaScript cannot kill
// the code: it runs on until it next checks the signal. Skill code that swallows an error on the way
// (a walk's failure caught and ignored, say) then goes on with its next step while the next action,
// or a reflex, has the bot. Recording 50: a smelting action timed out on its way to a furnace; 8 s
// later, eight seconds into the next action (a climb), it opened the furnace, and the climb failed
// with "invalid operation".
//
// Each action's code runs in an async scope that carries its signal (AsyncLocalStorage follows it
// through every await, timer and promise it starts). The bot's methods that act are wrapped once: a
// call from the scope of a stopped action is refused, an async one with a rejection, a sync one by
// doing nothing (a throw from a timer would end the process); a call that only stops or lets go
// passes. Calls from anywhere else (the agent loop, the reflexes, the bot's own plugins on their
// ticks) pass as before.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Bot } from 'mineflayer';

const scope = new AsyncLocalStorage<AbortSignal>();

/** Run an action's code in its own scope (see fenceStaleCalls). */
export function inActionScope<T>(signal: AbortSignal, fn: () => T): T {
  return scope.run(signal, fn);
}

/** True when the code running now belongs to an action that has been stopped. */
export function calledFromStoppedAction(): boolean {
  return scope.getStore()?.aborted === true;
}

/** Act and return a promise: refused with a rejection. */
const ASYNC = [
  'dig', 'placeBlock', 'placeEntity', 'activateBlock', 'activateEntity', 'activateEntityAt', 'equip', 'unequip', 'toss', 'tossStack',
  'craft', 'consume', 'openFurnace', 'openContainer', 'openChest', 'openBlock', 'openEntity', 'openDispenser', 'sleep', 'fish', 'look', 'lookAt',
] as const;
/**
 * Act at once: refused by doing nothing. Calls that stop or let go (a key released, the goal set to
 * none, the pathfinder stopped) always pass: refused, they could leave a key held down for good, as
 * when a jump it was finishing lands after its action ended.
 */
const SYNC = ['activateItem', 'attack', 'swingArm', 'setControlState'] as const;
const PATHFINDER_ASYNC = ['goto'] as const;
const PATHFINDER_SYNC = ['setGoal'] as const;
/** The calls of those that only stop something. */
const releases = (name: string, args: unknown[]) => (name === 'setControlState' && !args[1]) || (name === 'setGoal' && !args[0]);

const fenced = new WeakSet<object>();

export class StoppedActionError extends Error {
  constructor(name: string) {
    super(`bot.${name}() was called by an action that had already been stopped`);
    this.name = 'ActionAbortedError';
  }
}

function wrap(target: Record<string, unknown>, name: string, label: string, async: boolean, refused: (label: string) => void): void {
  const fn = target[name];
  if (typeof fn !== 'function') return;
  target[name] = function (this: unknown, ...args: unknown[]) {
    if (calledFromStoppedAction() && !releases(name, args)) {
      refused(label);
      return async ? Promise.reject(new StoppedActionError(label)) : undefined;
    }
    return (fn as (...a: unknown[]) => unknown).apply(this, args);
  };
}

/**
 * Wrap the bot's acting methods so that a stopped action's calls are refused. Call once the plugins
 * are loaded (the pathfinder's are wrapped if it is there); calling again does nothing.
 */
export function fenceStaleCalls(bot: Bot, onRefused: (label: string) => void = () => {}): void {
  const b = bot as unknown as Record<string, unknown>;
  if (!fenced.has(b)) {
    fenced.add(b);
    for (const n of ASYNC) wrap(b, n, n, true, onRefused);
    for (const n of SYNC) wrap(b, n, n, false, onRefused);
  }
  const pf = b.pathfinder as Record<string, unknown> | undefined;
  if (pf && !fenced.has(pf)) {
    fenced.add(pf);
    for (const n of PATHFINDER_ASYNC) wrap(pf, n, `pathfinder.${n}`, true, onRefused);
    for (const n of PATHFINDER_SYNC) wrap(pf, n, `pathfinder.${n}`, false, onRefused);
  }
}
