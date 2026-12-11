import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAction } from '../../src/agent/parse.js';
import { looksLikeUsageLimit, parseResetTime } from '../../src/llm/usageLimit.js';
import { ClaudeAgentSdkProvider, type QueryFn } from '../../src/llm/claudeAgentSdk.js';
import { LLMAuthError, LLMError, UsageLimitError } from '../../src/llm/types.js';
import { assertSubscriptionAuth, ConfigError } from '../../src/config.js';

// ---------------------------------------------------------------- parseAction

test('parseAction accepts a plain JSON object', () => {
  const r = parseAction('{"thought":"t","subgoal":"s","code":"return 1"}');
  assert.deepEqual(r, { ok: true, action: { thought: 't', subgoal: 's', code: 'return 1' } });
});

test('parseAction tolerates fences and surrounding prose', () => {
  const r = parseAction('Sure!\n```json\n{"thought":"t","code":"await x()"}\n```');
  assert.equal(r.ok, true);
  const r2 = parseAction('Here: {"thought":"t","code":"a"} done');
  assert.equal(r2.ok, true);
});

test('parseAction reports what is wrong', () => {
  assert.match((parseAction('no json here') as { error: string }).error, /no JSON object/);
  assert.match((parseAction('{"thought": "t", "code": }') as { error: string }).error, /Invalid JSON/);
  assert.match((parseAction('{"thought":"t"}') as { error: string }).error, /"code"/);
  assert.match((parseAction('{"thought":"t","code":"x","subgoal":5}') as { error: string }).error, /subgoal/);
});

// ---------------------------------------------------------------- usage limit text

test('recognizes usage-limit messages', () => {
  assert.ok(looksLikeUsageLimit('Claude AI usage limit reached|1767225600'));
  assert.ok(looksLikeUsageLimit("You've hit your limit · resets 3pm (Europe/London)"));
  assert.ok(looksLikeUsageLimit('5-hour limit reached ∙ resets 3:30am'));
  assert.ok(!looksLikeUsageLimit('{"thought":"limit the search radius","code":"x"}'));
});

test('parses epoch reset times', () => {
  assert.equal(parseResetTime('Claude AI usage limit reached|1767225600')?.toISOString(), '2026-01-01T00:00:00.000Z');
});

test('parses clock reset times in a time zone', () => {
  const now = new Date('2026-12-09T10:00:00Z');
  // 3pm London (UTC+0 in December) → 15:00Z today
  assert.equal(parseResetTime("You've hit your limit · resets 3pm (Europe/London)", now)?.toISOString(), '2026-12-09T15:00:00.000Z');
  // 3am New York (UTC-5) has passed today (08:00Z) → tomorrow 08:00Z
  assert.equal(parseResetTime('limit reached ∙ resets 3am (America/New_York)', now)?.toISOString(), '2026-12-10T08:00:00.000Z');
  assert.equal(parseResetTime('Weekly limit reached ∙ resets Dec 12, 9:30pm (UTC)', now)?.toISOString(), '2026-12-12T21:30:00.000Z');
  assert.equal(parseResetTime('nothing useful', now), undefined);
});

// ---------------------------------------------------------------- Claude Agent SDK provider

function fakeQuery(messages: unknown[], captured?: { options?: Record<string, unknown> }): QueryFn {
  return ((params: { prompt: string; options?: Record<string, unknown> }) => {
    if (captured) captured.options = params.options;
    return (async function* () {
      for (const m of messages) yield m;
    })();
  }) as unknown as QueryFn;
}

const assistant = (text: string, error?: string) => ({
  type: 'assistant',
  message: { model: 'claude-opus-5-5', content: [{ type: 'text', text }] },
  ...(error ? { error } : {}),
});
const success = (text: string, isError = false, extra: Record<string, unknown> = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: isError,
  result: text,
  usage: { input_tokens: 100, output_tokens: 20 },
  ...extra,
});

test('provider returns text and disables tools / settings', async () => {
  const captured: { options?: Record<string, unknown> } = {};
  const p = new ClaudeAgentSdkProvider({ model: 'claude-opus-5-5', effort: 'medium', queryFn: fakeQuery([assistant('{"a":1}'), success('{"a":1}')], captured) });
  const r = await p.complete({ system: 'sys', prompt: 'hi', purpose: 'plan' });
  assert.equal(r.text, '{"a":1}');
  assert.equal(r.usage?.inputTokens, 100);
  const o = captured.options!;
  assert.deepEqual(o.tools, []);
  assert.equal(o.maxTurns, 1);
  assert.deepEqual(o.settingSources, []);
  assert.equal(o.systemPrompt, 'sys');
  assert.equal(o.model, 'claude-opus-5-5');
  assert.equal((o.env as Record<string, unknown>).ANTHROPIC_API_KEY, undefined);
});

test('provider turns a rejected rate_limit_event into UsageLimitError with reset time', async () => {
  const p = new ClaudeAgentSdkProvider({
    queryFn: fakeQuery([
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1767225600, rateLimitType: 'five_hour' } },
      assistant("You've hit your limit · resets 12am (UTC)", 'rate_limit'),
      success("You've hit your limit · resets 12am (UTC)", true),
    ]),
  });
  await assert.rejects(p.complete({ system: 's', prompt: 'p', purpose: 'plan' }), (err: unknown) => {
    assert.ok(err instanceof UsageLimitError);
    assert.equal(err.resetsAt?.toISOString(), '2026-01-01T00:00:00.000Z');
    assert.equal(err.limitType, 'five_hour');
    return true;
  });
});

test('provider recognizes a usage-limit message without a structured event', async () => {
  const p = new ClaudeAgentSdkProvider({ queryFn: fakeQuery([assistant('Claude AI usage limit reached|1767225600'), success('Claude AI usage limit reached|1767225600', true)]) });
  await assert.rejects(p.complete({ system: 's', prompt: 'p', purpose: 'plan' }), UsageLimitError);
});

test('provider reports auth failures as LLMAuthError', async () => {
  const p = new ClaudeAgentSdkProvider({ queryFn: fakeQuery([assistant('Invalid API key · Please run /login', 'authentication_failed'), success('Invalid API key · Please run /login', true)]) });
  await assert.rejects(p.complete({ system: 's', prompt: 'p', purpose: 'plan' }), LLMAuthError);
});

test('provider reports other failures as LLMError', async () => {
  const p = new ClaudeAgentSdkProvider({ queryFn: fakeQuery([{ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['boom'] }]) });
  await assert.rejects(p.complete({ system: 's', prompt: 'p', purpose: 'plan' }), LLMError);
});

test('a warning rate_limit_event is passed through as a warning', async () => {
  const p = new ClaudeAgentSdkProvider({
    queryFn: fakeQuery([{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', utilization: 0.8, rateLimitType: 'five_hour' } }, success('ok')]),
  });
  const r = await p.complete({ system: 's', prompt: 'p', purpose: 'plan' });
  assert.deepEqual(r.warnings, ['Usage warning: 80% of five_hour limit used']);
});

// ---------------------------------------------------------------- auth guard

test('refuses to start with ANTHROPIC_API_KEY set', () => {
  assert.throws(() => assertSubscriptionAuth({ ANTHROPIC_API_KEY: 'sk-test' }), ConfigError);
  assert.throws(() => assertSubscriptionAuth({ ANTHROPIC_AUTH_TOKEN: 'x' }), ConfigError);
  assert.doesNotThrow(() => assertSubscriptionAuth({ CLAUDE_CODE_OAUTH_TOKEN: 'x', ANTHROPIC_API_KEY: '' }));
});
