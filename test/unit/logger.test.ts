import assert from 'node:assert/strict';
import { test } from 'node:test';
import { log } from '../../src/log/logger.js';

test('logger: with DEBUG off, debug lines are kept and printed once on a dump', () => {
  const was = process.env.DEBUG;
  delete process.env.DEBUG;
  const printed: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => {
    printed.push(a.join(' '));
  };
  try {
    log.debug('tick: running fight; health=13');
    log.debug('fight: swing at zombie', { reach: 2.1 });
    assert.equal(printed.length, 0, 'nothing printed while DEBUG is off');
    log.dumpRecentDebug('the death');
    assert.ok(printed.some((l) => l.includes('tick: running fight; health=13')));
    assert.ok(printed.some((l) => l.includes('fight: swing at zombie {"reach":2.1}')));
    assert.ok(printed[0]!.includes('before the death'));
    const n = printed.length;
    log.dumpRecentDebug('the next death');
    assert.equal(printed.length, n, 'a second dump has nothing new to print');
  } finally {
    console.log = orig;
    if (was !== undefined) process.env.DEBUG = was;
  }
});
