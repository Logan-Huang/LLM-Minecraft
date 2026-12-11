// The sandbox gets a Proxy of the bot instead of the bot itself:
// - every method call (including bot.pathfinder.*, bot.pvp.*, bot.collectBlock.*) throws once the
//   action has been stopped, so code left running after a timeout cannot keep steering the bot;
// - listeners registered with bot.on/once are removed when the action ends;
// - bot.quit()/bot.end() are refused, and constructor/__proto__ are hidden;
// - bot.dig() refuses blocks that would let lava out or drop the bot down a long shaft.

import type { Bot } from 'mineflayer';
import type { Block } from 'prismarine-block';

const NAMESPACES = new Set(['pathfinder', 'pvp', 'collectBlock', 'tool']);
const HIDDEN = new Set(['constructor', '__proto__', 'prototype']);
const LISTEN = new Set(['on', 'once', 'addListener', 'prependListener', 'prependOnceListener']);
const DENIED: Record<string, string> = {
  quit: 'bot.quit() is not allowed: the agent manages the connection',
  end: 'bot.end() is not allowed: the agent manages the connection',
  connect: 'bot.connect() is not allowed: the agent manages the connection',
};

export interface BotProxyHandle {
  proxy: Bot;
  /** Removes listeners the action registered. Call when the action ends. */
  dispose(): void;
}

export function createBotProxy(bot: Bot, signal: AbortSignal): BotProxyHandle {
  const listeners: Array<[string | symbol, (...args: unknown[]) => void]> = [];
  const nsProxies = new Map<string, object>();

  const wrap = (target: object, fn: (...args: unknown[]) => unknown, name: string, root: boolean) =>
    function (...args: unknown[]) {
      if (signal.aborted) throw new Error(`bot.${name}() was called after the action was stopped`);
      if (root && LISTEN.has(name) && typeof args[1] === 'function') {
        listeners.push([args[0] as string | symbol, args[1] as (...a: unknown[]) => void]);
      }
      if (root && name === 'dig' && args[0] && typeof args[0] === 'object') {
        const hazard = digHazard(bot, args[0] as Block);
        if (hazard) return Promise.reject(new Error(hazard));
      }
      return fn.apply(target, args);
    };

  const make = <T extends object>(target: T, path: string, root: boolean): T =>
    new Proxy(target, {
      get(t, prop) {
        if (typeof prop === 'string') {
          if (HIDDEN.has(prop)) return undefined;
          if (root && Object.hasOwn(DENIED, prop)) {
            return () => {
              throw new Error(DENIED[prop]);
            };
          }
        }
        const value = Reflect.get(t, prop, t) as unknown;
        if (typeof value === 'function') {
          return wrap(t, value as (...a: unknown[]) => unknown, `${path}${String(prop)}`, root);
        }
        if (root && typeof prop === 'string' && NAMESPACES.has(prop) && value && typeof value === 'object') {
          let p = nsProxies.get(prop);
          if (!p) {
            p = make(value as object, `${prop}.`, false);
            nsProxies.set(prop, p);
          }
          return p;
        }
        return value;
      },
      getPrototypeOf() {
        return null;
      },
    });

  return {
    proxy: make(bot, '', true),
    dispose() {
      for (const [event, fn] of listeners) (bot as unknown as NodeJS.EventEmitter).removeListener(event, fn);
      listeners.length = 0;
    },
  };
}

const isLava = (b: Block | null | undefined) => b?.name === 'lava';
const isAir = (b: Block | null | undefined) => !b || b.boundingBox === 'empty';

/**
 * Why digging this block would be a classic way to die, or undefined if it looks fine:
 * lava right behind it, or it is the block under the bot's feet with lava or a long drop below.
 */
export function digHazard(bot: Bot, block: Block): string | undefined {
  const p = block.position;
  if (!p || typeof bot.blockAt !== 'function') return undefined;
  const where = `${block.name} at (${p.x}, ${p.y}, ${p.z})`;
  for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]] as const) {
    if (isLava(bot.blockAt(p.offset(dx, dy, dz)))) {
      return `Refused to dig ${where}: there is lava right behind it. Mine from another side, or cover the lava first (place a block on it).`;
    }
  }
  const feet = bot.entity?.position?.floored();
  if (feet && p.x === feet.x && p.z === feet.z && p.y === feet.y - 1) {
    let drop = 0;
    while (drop < 6 && isAir(bot.blockAt(p.offset(0, -(drop + 1), 0)))) drop++;
    const below = bot.blockAt(p.offset(0, -(drop + 1), 0));
    if (isLava(below)) return `Refused to dig ${where}: it is under your feet and there is lava below. Step aside first.`;
    if (drop >= 4) return `Refused to dig ${where}: it is under your feet with a drop of ${drop >= 6 ? 'more than 5' : drop} blocks below. Step aside, or dig a staircase.`;
  }
  return undefined;
}
