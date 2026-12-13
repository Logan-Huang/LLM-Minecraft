import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instrument } from '../../src/sandbox/instrument.js';
import { runSandboxed } from '../../src/sandbox/runner.js';
import { createBotProxy, digHazard } from '../../src/sandbox/botProxy.js';
import { Vec3 } from 'vec3';
import { EventEmitter } from 'node:events';

const run = (code: string, extra: Record<string, unknown> = {}, timeoutMs = 2000) =>
  runSandboxed({ code, timeoutMs, globals: () => extra });

test('returns values and captures logs', async () => {
  const r = await run(`log('hello', {a: 1}); await sleep(10); return {x: 1, y: 2, z: 3, n: 'ok'};`);
  assert.equal(r.ok, true);
  assert.deepEqual(r.logs, ['hello {"a":1}']);
  assert.match(r.returnValue!, /"n":"ok"/);
});

test('calls exposed skills', async () => {
  const r = await run(`return await double(21);`, { double: async (n: number) => n * 2 });
  assert.equal(r.ok, true);
  assert.equal(r.returnValue, '42');
});

test('reports thrown errors with a line number', async () => {
  const r = await run(`const a = 1;\nthrow new Error('boom');`);
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Error: boom');
  assert.match(r.stack ?? '', /action\.js:2/);
});

test('rejects forbidden identifiers before running', async () => {
  for (const code of [
    `require('fs')`,
    `process.exit(1)`,
    `bot.constructor.constructor('return process')()`,
    `globalThis.x = 1`,
    `const f = Function; f('x')`,
    `await import('fs')`,
    `x['__proto__']`,
    `eval('1')`,
  ]) {
    const r = await run(code, { bot: {}, x: {} });
    assert.equal(r.ok, false, code);
    assert.equal(r.phase, 'compile', code);
    assert.match(r.error!, /not available|not allowed/, code);
  }
});

test('string code generation is disabled inside the context', async () => {
  // A dynamically built property name slips past the static check, but the context's own
  // AsyncFunction constructor still refuses to compile strings.
  const r = await run(`const C = Reflect.get(Object.getPrototypeOf(async () => {}), 'constr' + 'uctor');\nreturn await C('return 1')();`);
  assert.equal(r.ok, false);
  assert.match(r.error!, /Code generation from strings disallowed/);
});

test('syntax errors are reported with user line numbers', async () => {
  const r = await run(`const a = 1;\nconst = 2;`);
  assert.equal(r.ok, false);
  assert.equal(r.phase, 'compile');
  assert.match(r.error!, /SyntaxError.*line 2/);
});

test('a synchronous infinite loop is stopped', async () => {
  const started = Date.now();
  const r = await runSandboxed({ code: `while (true) {}`, timeoutMs: 5000, stallMs: 300, globals: () => ({}) });
  assert.equal(r.ok, false);
  assert.match(r.error!, /without awaiting/);
  assert.ok(Date.now() - started < 2000);
});

test('an async loop is stopped at the timeout', async () => {
  const r = await run(`for (;;) { await sleep(20); }`, {}, 300);
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  assert.match(r.error!, /timed out/);
});

test('a hung promise is stopped at the timeout and the signal fires', async () => {
  let aborted = false;
  const r = await runSandboxed({
    code: `await hang();`,
    timeoutMs: 200,
    globals: (rt) => ({
      hang: () =>
        new Promise((_, reject) => {
          rt.signal.addEventListener('abort', () => {
            aborted = true;
            reject(new Error('stopped'));
          });
        }),
    }),
  });
  assert.equal(r.timedOut, true);
  assert.equal(aborted, true);
});

test('an outer interrupt stops the action', async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort('reflex: zombie'), 50);
  const r = await runSandboxed({ code: `while (true) await sleep(10);`, timeoutMs: 5000, interrupt: ac.signal, globals: () => ({}) });
  assert.equal(r.ok, false);
  assert.equal(r.interrupted, true);
  assert.match(r.error!, /reflex: zombie/);
});

test('timers created by the action are cleared when it ends', async () => {
  let fired = 0;
  const r = await run(`setTimeout(() => ping(), 100); return 'done';`, { ping: () => fired++ });
  assert.equal(r.ok, true);
  await new Promise((res) => setTimeout(res, 200));
  assert.equal(fired, 0);
});

test('instrument adds loop guards without changing line numbers', () => {
  const r = instrument(`for (let i = 0; i < 3; i++) x();\nwhile (a) { b(); }`);
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal((r.source.match(/__tick\(\);/g) ?? []).length, 2);
    assert.equal(r.source.split('\n').length, 4);
  }
});

test('bot proxy blocks calls after abort, removes listeners, hides constructor', () => {
  class FakeBot extends EventEmitter {
    pathfinder = { goto: () => 'went' };
    chat(msg: string) {
      return `said ${msg}`;
    }
  }
  const bot = new FakeBot();
  const ac = new AbortController();
  const { proxy, dispose } = createBotProxy(bot as never, ac.signal);
  const p = proxy as unknown as FakeBot & Record<string, unknown>;
  assert.equal(p.chat('hi'), 'said hi');
  assert.equal(p.pathfinder.goto(), 'went');
  assert.equal(p.constructor, undefined);
  assert.throws(() => (p.quit as () => void)(), /not allowed/);
  p.on('chat', () => {});
  assert.equal(bot.listenerCount('chat'), 1);
  dispose();
  assert.equal(bot.listenerCount('chat'), 0);
  ac.abort();
  assert.throws(() => p.chat('late'), /after the action was stopped/);
  assert.throws(() => p.pathfinder.goto(), /after the action was stopped/);
});

test('bot.dig refuses blocks with lava behind them or a long drop under the feet', async () => {
  const world = new Map<string, string>();
  const key = (v: Vec3) => `${v.x},${v.y},${v.z}`;
  const blockAt = (v: Vec3) => {
    const name = world.get(key(v)) ?? 'stone';
    return { name, position: v, boundingBox: name === 'air' || name === 'lava' ? 'empty' : 'block' };
  };
  const bot = { entity: { position: new Vec3(0.5, 64, 0.5) }, blockAt, dig: async () => 'dug' };
  const ac = new AbortController();
  const { proxy } = createBotProxy(bot as never, ac.signal);
  const dig = (proxy as unknown as { dig: (b: unknown) => Promise<unknown> }).dig;
  // Plain stone to the side: fine.
  assert.equal(await dig(blockAt(new Vec3(3, 64, 0))), 'dug');
  // Lava next to the target.
  world.set('4,64,0', 'lava');
  await assert.rejects(dig(blockAt(new Vec3(3, 64, 0))), /lava right behind it/);
  // Under the feet with solid ground below: fine. With a cave below: refused.
  assert.equal(digHazard(bot as never, blockAt(new Vec3(0, 63, 0)) as never), undefined);
  for (let y = 58; y <= 62; y++) world.set(`0,${y},0`, 'air');
  assert.match(digHazard(bot as never, blockAt(new Vec3(0, 63, 0)) as never) ?? '', /drop of 5 blocks/);
  world.set('0,62,0', 'lava');
  assert.match(digHazard(bot as never, blockAt(new Vec3(0, 63, 0)) as never) ?? '', /lava/);
});

test('a stopped action cannot act on the bot: recording 50 opened a furnace 8 s into the next action', async () => {
  const { fenceStaleCalls } = await import('../../src/sandbox/actionScope.js');
  const did: string[] = [];
  const bot = {
    openFurnace: async (b: string) => {
      did.push(`open ${b}`);
      return 'furnace';
    },
    setControlState: (c: string, v: boolean) => did.push(`${c} ${v}`),
    clearControlStates: () => did.push('clear'),
    pathfinder: { goto: async () => did.push('goto'), setGoal: (g: unknown) => did.push(`goal ${g}`), stop: () => did.push('stop') },
  };
  const refused: string[] = [];
  fenceStaleCalls(bot as never, (what) => refused.push(what));
  fenceStaleCalls(bot as never); // a second call changes nothing
  let late: Promise<unknown> | undefined;
  let timerRan = false;
  // The action: walks (swallowing the stop, as ensureFurnace's walk did), then opens the furnace;
  // and leaves a timer behind that steers.
  const r = await runSandboxed({
    code: `await walkThenOpen(); return 'done';`,
    timeoutMs: 150,
    globals: () => ({
      walkThenOpen: async () => {
        await bot.pathfinder.goto();
        setTimeout(() => {
          bot.setControlState('forward', true);
          // Letting go and stopping still pass: a key held when the action stopped must come up.
          bot.setControlState('sneak', false);
          bot.pathfinder.setGoal(null);
          bot.clearControlStates();
          timerRan = true;
        }, 300);
        late = (async () => {
          await new Promise((res) => setTimeout(res, 300)).catch(() => {});
          return bot.openFurnace('furnace at 1,2,3');
        })();
        await late;
      },
    }),
  });
  assert.equal(r.timedOut, true);
  const result = await late!.then(
    () => 'opened',
    (e: Error) => e.message,
  );
  await new Promise((res) => setTimeout(res, 100));
  assert.match(result, /bot\.openFurnace\(\) was called by an action that had already been stopped/);
  assert.equal(timerRan, true, 'the timer ran, without throwing');
  assert.deepEqual(did, ['goto', 'sneak false', 'goal null', 'clear'], 'nothing but letting go reached the bot after the stop');
  assert.deepEqual(refused.sort(), ['openFurnace', 'setControlState']);
  // Outside any action (the agent loop, a reflex) the same calls pass.
  bot.setControlState('jump', true);
  assert.equal(await bot.openFurnace('f'), 'furnace');
  bot.pathfinder.setGoal(null);
  assert.deepEqual(did, ['goto', 'sneak false', 'goal null', 'clear', 'jump true', 'open f', 'goal null']);
  // And inside an action that has not been stopped.
  const ok = await runSandboxed({ code: `return await go();`, timeoutMs: 1000, globals: () => ({ go: async () => bot.openFurnace('g') }) });
  assert.equal(ok.ok, true);
  assert.equal(ok.returnValue, 'furnace');
});
