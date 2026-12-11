import type { Config } from '../config.js';
import { ClaudeAgentSdkProvider } from './claudeAgentSdk.js';
import { ScriptedProvider } from './scripted.js';
import type { LLMProvider } from './types.js';

export * from './types.js';

/**
 * The only place that knows which concrete provider is in use. To add one (for example the
 * Anthropic API with an API key), implement LLMProvider and add a case here.
 */
export function createProvider(config: Config): LLMProvider {
  switch (config.llm.provider) {
    case 'claude-agent-sdk':
      return new ClaudeAgentSdkProvider({
        model: config.llm.model,
        effort: config.llm.effort,
        timeoutMs: config.llm.timeoutMs,
      });
    case 'scripted':
      return new ScriptedProvider();
  }
}
