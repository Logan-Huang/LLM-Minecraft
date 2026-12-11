// Every model call in the agent goes through LLMProvider. To switch to an API key or another
// vendor, implement this interface and register it in src/llm/index.ts.

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface LLMRequest {
  system: string;
  prompt: string;
  /** What the call is for, used in logs: "plan", "plan-retry", "skill", ... */
  purpose: string;
  signal?: AbortSignal;
}

export interface LLMUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
}

export interface LLMResponse {
  text: string;
  durationMs: number;
  model?: string;
  usage?: LLMUsage;
  /** Provider-side warnings worth logging (e.g. "80% of 5-hour limit used"). */
  warnings?: string[];
}

export interface LLMProvider {
  readonly name: string;
  complete(req: LLMRequest): Promise<LLMResponse>;
}

/** The subscription's usage limit was hit. The agent pauses until `resetsAt` (or backs off). */
export class UsageLimitError extends Error {
  constructor(
    message: string,
    readonly resetsAt?: Date,
    readonly limitType?: string,
  ) {
    super(message);
    this.name = 'UsageLimitError';
  }
}

/** Authentication is missing or broken. Not retryable: the user has to fix it. */
export class LLMAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LLMAuthError';
  }
}

/** Any other model-call failure; retried with backoff by the agent. */
export class LLMError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LLMError';
  }
}
