// Entry point: npm start -- [--goal "<text>"] [--max-turns N] [--viewer] [--provider scripted] [--fresh]

import { runAgent } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { LLMAuthError } from './llm/index.js';
import { log } from './log/logger.js';

async function main(): Promise<number> {
  const config = loadConfig();
  const { outcome } = await runAgent(config, { handleSignals: true });
  return outcome.reason === 'disconnected' ? 1 : 0;
}

main().then(
  (code) => setTimeout(() => process.exit(code), 300),
  (err) => {
    if (err instanceof ConfigError || err instanceof LLMAuthError) log.error(err.message);
    else log.error(err instanceof Error ? (err.stack ?? err.message) : err);
    setTimeout(() => process.exit(1), 300);
  },
);
