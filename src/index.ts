// Entry point: npm start -- [--goal "<text>"] [--max-turns N] [--viewer] [--provider scripted] [--fresh]

import { runAgent } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { LLMAuthError } from './llm/index.js';
import { log } from './log/logger.js';

/** Seconds between reconnect attempts: quick at first (a server restart), then every 2 minutes. */
const RECONNECT_WAITS = [5, 10, 20, 40, 80];
const reconnectDelayMs = (attempt: number) => (RECONNECT_WAITS[attempt] ?? 120) * 1000;

async function main(): Promise<number> {
  const config = loadConfig();
  let attempt = 0;
  let everConnected = false;
  for (;;) {
    let connected = false;
    let sessionStart = 0;
    try {
      const { outcome } = await runAgent(config, {
        handleSignals: true,
        onSpawn: () => {
          connected = everConnected = true;
          sessionStart = Date.now();
        },
      });
      if (outcome.reason !== 'disconnected') return 0;
      if (!config.reconnect) return 1;
      log.warn('Disconnected from the server.');
    } catch (err) {
      // Bad settings, a missing login or a server that was never reachable: fail at once with the error.
      if (err instanceof ConfigError || err instanceof LLMAuthError || !config.reconnect || !everConnected) throw err;
      log.warn(`Lost the connection: ${(err as Error).message}`);
    }
    // A session that lasted a while was a working connection: start the waits over.
    if (connected && Date.now() - sessionStart > 10 * 60_000) attempt = 0;
    const wait = reconnectDelayMs(attempt++);
    log.info(`Reconnecting in ${Math.round(wait / 1000)} s (attempt ${attempt}; --no-reconnect to exit instead). Progress is saved.`);
    await new Promise((r) => setTimeout(r, wait));
  }
}

main().then(
  (code) => setTimeout(() => process.exit(code), 300),
  (err) => {
    if (err instanceof ConfigError || err instanceof LLMAuthError) log.error(err.message);
    else log.error(err instanceof Error ? (err.stack ?? err.message) : err);
    setTimeout(() => process.exit(1), 300);
  },
);
