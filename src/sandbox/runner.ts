// Runs one piece of LLM-written code in a node:vm context with a hard timeout and an abort signal.
//
// The context only contains what the caller passes in (bot proxy, skills, minecraft-data, a logger)
// plus abort-aware timers. String code generation (eval/new Function) and WebAssembly are disabled
// inside the context. On timeout the abort signal fires: skills and the bot proxy throw on their next
// call, and loop guards (__tick) stop synchronous loops.

import vm from 'node:vm';
import { instrument } from './instrument.js';
import { inActionScope } from './actionScope.js';

export class ActionTimeoutError extends Error {
  constructor(ms: number) {
    super(`Action timed out after ${Math.round(ms / 1000)}s and was stopped. Split the work into smaller steps.`);
    this.name = 'ActionTimeoutError';
  }
}

export class ActionAbortedError extends Error {
  constructor(message = 'Action was stopped') {
    super(message);
    this.name = 'ActionAbortedError';
  }
}

export interface SandboxRuntime {
  signal: AbortSignal;
  deadline: number;
  log: (...args: unknown[]) => void;
}

export interface RunOptions {
  code: string;
  timeoutMs: number;
  /** Builds the globals exposed to the code. Called once per run. */
  globals: (rt: SandboxRuntime) => Record<string, unknown>;
  /** Called after the run settles (success, error or timeout), e.g. to stop bot movement. */
  onFinish?: (reason: 'ok' | 'error' | 'timeout') => void | Promise<void>;
  /** Called for each log() line as it happens. */
  onLog?: (line: string) => void;
  /** Max time a loop may run without yielding to the event loop. */
  stallMs?: number;
  /** An outer signal (e.g. a reflex interrupt) that stops the action. */
  interrupt?: AbortSignal;
  /** Learned skills: compiled into the same context and callable by name, each call reported. */
  learned?: {
    skills: SandboxSkill[];
    /** A call finished. Calls cut short by a timeout or an interrupt are not reported. */
    onResult?: (name: string, ok: boolean, error?: string) => void;
  };
}

/** A learned skill as the sandbox runs it: `async function name(params) { body }`. */
export interface SandboxSkill {
  name: string;
  params: string;
  body: string;
}

/**
 * The wrapper a learned skill's body is compiled in (see instrument()); the prefix is one line so
 * line numbers match the body. Strict mode is set outside the function: a function with default
 * parameters may not declare it itself.
 */
export function skillPrefix(name: string, params: string): string {
  return `(() => {"use strict"; return async function ${name}(${params}) {\n`;
}
export const SKILL_SUFFIX = '\n}})()';

export interface RunResult {
  ok: boolean;
  returnValue?: string;
  error?: string;
  stack?: string;
  logs: string[];
  durationMs: number;
  timedOut: boolean;
  interrupted: boolean;
  phase: 'compile' | 'run';
}

const MAX_LOG_LINES = 40;
const MAX_LOG_LINE = 300;

export async function runSandboxed(opts: RunOptions): Promise<RunResult> {
  const started = Date.now();
  const logs: string[] = [];
  const inst = instrument(opts.code);
  if (!inst.ok) {
    await opts.onFinish?.('error');
    return { ok: false, error: inst.error, logs, durationMs: 0, timedOut: false, interrupted: false, phase: 'compile' };
  }

  const controller = new AbortController();
  const deadline = started + opts.timeoutMs;
  const stallMs = opts.stallMs ?? 3000;
  let lastBeat = Date.now();
  const heartbeat = setInterval(() => (lastBeat = Date.now()), 100);
  const onInterrupt = () => controller.abort(new ActionAbortedError(String(opts.interrupt?.reason ?? 'Action interrupted')));
  if (opts.interrupt?.aborted) onInterrupt();
  opts.interrupt?.addEventListener('abort', onInterrupt, { once: true });

  const pushLog = (...args: unknown[]) => {
    const text = args.map((a) => (typeof a === 'string' ? a : serialize(a, 300) ?? String(a))).join(' ');
    const lineText = text.length > MAX_LOG_LINE ? `${text.slice(0, MAX_LOG_LINE)}…` : text;
    if (logs.length < MAX_LOG_LINES) logs.push(lineText);
    else if (logs.length === MAX_LOG_LINES) logs.push('… (more log lines dropped)');
    opts.onLog?.(lineText);
  };

  const throwIfStopped = () => {
    if (controller.signal.aborted) {
      const r = controller.signal.reason;
      throw r instanceof Error ? r : new ActionAbortedError();
    }
  };

  const tick = () => {
    throwIfStopped();
    const now = Date.now();
    if (now > deadline) {
      const err = new ActionTimeoutError(opts.timeoutMs);
      controller.abort(err);
      throw err;
    }
    if (now - lastBeat > stallMs) {
      throw new Error(
        `A loop ran for over ${stallMs / 1000}s without awaiting anything, which freezes the bot. ` +
          'Add `await sleep(50)` inside long loops or do less work per turn.',
      );
    }
  };

  // Abort-aware timers. Ids are plain numbers so no host objects leak into the sandbox.
  const timers = new Map<number, NodeJS.Timeout>();
  let nextTimerId = 1;
  const addTimer = (repeat: boolean, fn: unknown, ms: unknown, args: unknown[]) => {
    if (typeof fn !== 'function') throw new TypeError('timer callback must be a function');
    const id = nextTimerId++;
    const run = () => {
      if (!repeat) timers.delete(id);
      if (!controller.signal.aborted) (fn as (...a: unknown[]) => void)(...args);
    };
    const delay = Math.max(0, Number(ms) || 0);
    timers.set(id, repeat ? setInterval(run, Math.max(10, delay)) : setTimeout(run, delay));
    return id;
  };
  const clearTimer = (id: unknown) => {
    const t = timers.get(Number(id));
    if (t) {
      clearTimeout(t);
      clearInterval(t);
      timers.delete(Number(id));
    }
  };
  const sleep = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      try {
        throwIfStopped();
      } catch (e) {
        reject(e);
        return;
      }
      const remaining = deadline - Date.now();
      const t = setTimeout(done, Math.max(0, Math.min(Number(ms) || 0, remaining + 10)));
      function done() {
        controller.signal.removeEventListener('abort', onAbort);
        if (controller.signal.aborted) reject(controller.signal.reason);
        else resolve();
      }
      function onAbort() {
        clearTimeout(t);
        reject(controller.signal.reason);
      }
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });

  const runtime: SandboxRuntime = { signal: controller.signal, deadline, log: pushLog };
  const logger = { log: pushLog, info: pushLog, warn: pushLog, error: pushLog, debug: pushLog };
  const sandbox: Record<string, unknown> = {
    ...opts.globals(runtime),
    __tick: tick,
    sleep,
    log: pushLog,
    console: logger,
    setTimeout: (fn: unknown, ms?: unknown, ...a: unknown[]) => addTimer(false, fn, ms, a),
    setInterval: (fn: unknown, ms?: unknown, ...a: unknown[]) => addTimer(true, fn, ms, a),
    clearTimeout: clearTimer,
    clearInterval: clearTimer,
  };

  let fn: () => Promise<unknown>;
  try {
    const context = vm.createContext(sandbox, {
      name: 'llm-action',
      codeGeneration: { strings: false, wasm: false },
    });
    defineLearned(context);
    const script = new vm.Script(inst.source, { filename: 'action.js', lineOffset: -1 });
    fn = script.runInContext(context, { timeout: 1000 }) as () => Promise<unknown>;
  } catch (err) {
    cleanup();
    await opts.onFinish?.('error');
    return { ok: false, ...describeError(err), logs, durationMs: Date.now() - started, timedOut: false, interrupted: false, phase: 'compile' };
  }

  function defineLearned(context: vm.Context) {
    const report = (name: string, ok: boolean, err?: unknown) => {
      // A timeout or an interrupt stops whatever skill was running: that says nothing about the skill.
      if (!ok && controller.signal.aborted) return;
      try {
        opts.learned?.onResult?.(name, ok, ok ? undefined : describeError(err).error);
      } catch {
        // bookkeeping must never break the action
      }
    };
    for (const sk of opts.learned?.skills ?? []) {
      if (Object.hasOwn(sandbox, sk.name)) continue; // never shadow a built-in
      let impl: ((...a: unknown[]) => unknown) | undefined;
      let problem = '';
      const inst = instrument(sk.body, skillPrefix(sk.name, sk.params), SKILL_SUFFIX);
      if (!inst.ok) problem = inst.error;
      else {
        try {
          impl = new vm.Script(inst.source, { filename: `skill-${sk.name}.js`, lineOffset: -1 }).runInContext(context, { timeout: 1000 });
        } catch (err) {
          problem = describeError(err).error;
        }
      }
      (context as Record<string, unknown>)[sk.name] = impl
        ? (...args: unknown[]) => {
            throwIfStopped();
            let value: unknown;
            try {
              value = impl!(...args);
            } catch (err) {
              report(sk.name, false, err);
              throw err;
            }
            return Promise.resolve(value).then(
              (v) => {
                report(sk.name, true);
                return v;
              },
              (err) => {
                report(sk.name, false, err);
                throw err;
              },
            );
          }
        : () => {
            throw new Error(`The learned skill ${sk.name} could not be loaded: ${problem}`);
          };
    }
  }

  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      const err = new ActionTimeoutError(opts.timeoutMs);
      controller.abort(err);
      reject(err);
    }, opts.timeoutMs);
  });
  const stopped = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  });
  stopped.catch(() => {});
  timeout.catch(() => {});

  let outcome: 'ok' | 'error' | 'timeout' = 'ok';
  try {
    // In the action's own scope: once it is stopped, what it left running cannot act on the bot.
    const value = await Promise.race([Promise.resolve().then(() => inActionScope(controller.signal, () => fn())), timeout, stopped]);
    return {
      ok: true,
      returnValue: serialize(value),
      logs,
      durationMs: Date.now() - started,
      timedOut: false,
      interrupted: false,
      phase: 'run',
    };
  } catch (err) {
    const timedOut = err instanceof ActionTimeoutError;
    outcome = timedOut ? 'timeout' : 'error';
    return {
      ok: false,
      ...describeError(err),
      logs,
      durationMs: Date.now() - started,
      timedOut,
      interrupted: !timedOut && opts.interrupt?.aborted === true,
      phase: 'run',
    };
  } finally {
    clearTimeout(timeoutHandle);
    cleanup();
    await opts.onFinish?.(outcome);
  }

  function cleanup() {
    clearInterval(heartbeat);
    opts.interrupt?.removeEventListener('abort', onInterrupt);
    if (!controller.signal.aborted) controller.abort(new ActionAbortedError('The action already finished; this call came too late.'));
    for (const id of [...timers.keys()]) clearTimer(id);
  }
}

/** Errors may come from the sandbox realm (not `instanceof Error` here), so duck-type them. */
export function describeError(err: unknown): { error: string; stack?: string } {
  if (err && typeof err === 'object' && 'message' in err) {
    const e = err as { name?: string; message?: string; stack?: string };
    const name = e.name && e.name !== 'Error' ? `${e.name}: ` : 'Error: ';
    const message = `${name}${String(e.message)}`;
    return { error: message, stack: trimStack(e.stack) };
  }
  return { error: `Thrown value: ${serialize(err) ?? String(err)}` };
}

function trimStack(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  const frames = stack
    .split('\n')
    .slice(1)
    .filter((l) => l.includes('action.js') || l.includes('skill-'))
    .map((l) => l.trim())
    .slice(0, 6);
  return frames.length ? frames.join('\n') : undefined;
}

/** Turn any value (including bot objects with cycles) into a short readable string. */
export function serialize(value: unknown, maxLen = 1500): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return value.length > maxLen ? `${value.slice(0, maxLen)}…` : value;
  const seen = new WeakSet<object>();
  let depth = 0;
  try {
    const out = JSON.stringify(value, function (this: unknown, _key, v: unknown) {
      if (typeof v === 'function') return '[function]';
      if (typeof v === 'bigint') return v.toString();
      if (v && typeof v === 'object') {
        const o = v as Record<string, unknown>;
        if (typeof o.x === 'number' && typeof o.y === 'number' && typeof o.z === 'number' && Object.keys(o).length <= 3) {
          return `(${round(o.x)}, ${round(o.y)}, ${round(o.z)})`;
        }
        const pos = o.position as Record<string, number> | undefined;
        if (typeof o.name === 'string' && pos && typeof pos.x === 'number') {
          return `${o.name}@(${round(pos.x)}, ${round(pos.y)}, ${round(pos.z)})`;
        }
        if (typeof o.name === 'string' && typeof o.count === 'number' && typeof o.type === 'number') {
          return `${o.name} x${o.count}`;
        }
        if (seen.has(o)) return '[circular]';
        seen.add(o);
        if (v instanceof Map) return Object.fromEntries(v);
        if (v instanceof Set) return [...v];
        depth++;
        if (depth > 200) return '[…]';
      }
      return v;
    });
    if (out === undefined) return String(value);
    return out.length > maxLen ? `${out.slice(0, maxLen)}…` : out;
  } catch {
    return String(value).slice(0, maxLen);
  }
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}
