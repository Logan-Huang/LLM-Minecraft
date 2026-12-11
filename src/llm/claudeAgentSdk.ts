// LLM provider backed by the Claude Agent SDK, authenticated with the user's Claude subscription
// (`claude login`, or CLAUDE_CODE_OAUTH_TOKEN from `claude setup-token`).
//
// Each call is one query() with every built-in tool disabled and maxTurns: 1, so the model can only
// answer with text. Filesystem settings (CLAUDE.md, hooks, MCP servers, plugins) are not loaded.

import { query as sdkQuery, type Options, type SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { looksLikeUsageLimit, parseResetTime } from './usageLimit.js';
import {
  LLMAuthError,
  LLMError,
  UsageLimitError,
  type EffortLevel,
  type LLMProvider,
  type LLMRequest,
  type LLMResponse,
  type LLMUsage,
} from './types.js';

export type QueryFn = typeof sdkQuery;

export interface ClaudeAgentSdkOptions {
  model?: string;
  effort?: EffortLevel;
  timeoutMs?: number;
  /** Injected in tests to simulate SDK message streams. */
  queryFn?: QueryFn;
}

const AUTH_PATTERN =
  /invalid api key|please run \/login|not logged in|oauth token (?:has )?expired|authentication[_ ]failed|credit balance is too low/i;

export class ClaudeAgentSdkProvider implements LLMProvider {
  readonly name = 'claude-agent-sdk';
  private readonly queryFn: QueryFn;

  constructor(private readonly opts: ClaudeAgentSdkOptions = {}) {
    this.queryFn = opts.queryFn ?? sdkQuery;
  }

  async complete(req: LLMRequest): Promise<LLMResponse> {
    const started = Date.now();
    const abort = new AbortController();
    const timeoutMs = this.opts.timeoutMs ?? 300_000;
    const timer = setTimeout(() => abort.abort(new Error(`LLM call timed out after ${timeoutMs / 1000}s`)), timeoutMs);
    const onOuterAbort = () => abort.abort(req.signal?.reason);
    req.signal?.addEventListener('abort', onOuterAbort, { once: true });

    // The child process inherits our environment minus anything that would switch billing to the API.
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    env.CLAUDE_AGENT_SDK_CLIENT_APP = 'mc-llm-agent/0.1.0';

    const options: Options = {
      systemPrompt: req.system,
      tools: [], // disable every built-in tool
      maxTurns: 1,
      settingSources: [], // isolation: no CLAUDE.md, hooks, plugins or user settings
      strictMcpConfig: true,
      mcpServers: {},
      persistSession: false,
      abortController: abort,
      env,
      ...(this.opts.model ? { model: this.opts.model } : {}),
      ...(this.opts.effort ? { effort: this.opts.effort } : {}),
    };

    let assistantText = '';
    let resultText: string | undefined;
    let resultIsError = false;
    let resultSubtype: string | undefined;
    let apiErrorStatus: number | null | undefined;
    let assistantError: string | undefined;
    let model: string | undefined;
    let usage: LLMUsage | undefined;
    let rejected: { resetsAt?: number; type?: string } | undefined;
    const warnings: string[] = [];

    try {
      for await (const msg of this.queryFn({ prompt: req.prompt, options }) as AsyncIterable<SDKMessage>) {
        switch (msg.type) {
          case 'assistant': {
            if (msg.error) assistantError = msg.error;
            model = msg.message?.model ?? model;
            for (const block of msg.message?.content ?? []) {
              if (block.type === 'text') assistantText += block.text;
            }
            break;
          }
          case 'rate_limit_event': {
            const info = msg.rate_limit_info;
            if (info.status === 'rejected') {
              rejected = { resetsAt: info.resetsAt, type: info.rateLimitType };
            } else if (info.status === 'allowed_warning') {
              const pct = info.utilization !== undefined ? `${Math.round(info.utilization * 100)}%` : 'most';
              warnings.push(`Usage warning: ${pct} of ${info.rateLimitType ?? 'current'} limit used`);
            }
            break;
          }
          case 'result': {
            resultSubtype = msg.subtype;
            resultIsError = msg.is_error;
            if (msg.subtype === 'success') {
              resultText = msg.result;
              apiErrorStatus = msg.api_error_status;
            } else {
              resultText = msg.errors?.join('\n');
            }
            usage = {
              inputTokens: msg.usage?.input_tokens,
              outputTokens: msg.usage?.output_tokens,
              cacheReadTokens: msg.usage?.cache_read_input_tokens,
              cacheCreationTokens: msg.usage?.cache_creation_input_tokens,
            };
            break;
          }
          default:
            break;
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (abort.signal.aborted) {
        const reason = abort.signal.reason instanceof Error ? abort.signal.reason.message : 'LLM call aborted';
        throw new LLMError(reason);
      }
      this.classifyAndThrow(`${message}\n${assistantText}`, assistantError, rejected, apiErrorStatus);
      throw new LLMError(`Claude Agent SDK failed: ${message}`);
    } finally {
      clearTimeout(timer);
      req.signal?.removeEventListener('abort', onOuterAbort);
    }

    const text = (resultText ?? assistantText).trim();
    const failed = resultIsError || resultSubtype !== 'success' || assistantError !== undefined;
    if (failed || (rejected && looksLikeUsageLimit(text))) {
      this.classifyAndThrow(`${text}\n${assistantText}`, assistantError, rejected, apiErrorStatus);
      throw new LLMError(
        `Claude Agent SDK returned an error (${resultSubtype ?? 'no result'}${assistantError ? `, ${assistantError}` : ''}): ${text.slice(0, 500)}`,
      );
    }
    // A rejected rate_limit_event followed by a normal answer means extra usage covered the call.
    if (!text) throw new LLMError('Claude Agent SDK returned an empty response');
    return { text, durationMs: Date.now() - started, model, usage, warnings };
  }

  /** Called on a failed call: throws UsageLimitError / LLMAuthError when the evidence says so. */
  private classifyAndThrow(
    text: string,
    assistantError: string | undefined,
    rejected: { resetsAt?: number; type?: string } | undefined,
    apiErrorStatus: number | null | undefined,
  ): void {
    if (assistantError === 'authentication_failed' || assistantError === 'oauth_org_not_allowed' || AUTH_PATTERN.test(text)) {
      throw new LLMAuthError(
        'Claude authentication failed. Run `claude login` on this machine, or create a token with ' +
          '`claude setup-token` and put it in .env as CLAUDE_CODE_OAUTH_TOKEN. ' +
          `(details: ${text.trim().slice(0, 300) || assistantError})`,
      );
    }
    if (rejected || looksLikeUsageLimit(text) || assistantError === 'rate_limit' || apiErrorStatus === 429) {
      const resetsAt = rejected?.resetsAt ? new Date(rejected.resetsAt * 1000) : parseResetTime(text);
      throw new UsageLimitError(
        text.trim().split('\n')[0]?.slice(0, 200) || 'Usage limit reached',
        resetsAt,
        rejected?.type,
      );
    }
  }
}
