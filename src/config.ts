import dotenv from 'dotenv';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { EffortLevel } from './llm/types.js';

dotenv.config({ quiet: true });

export type ProviderName = 'claude-agent-sdk' | 'scripted';

export interface Config {
  mc: { host: string; port: number; username: string; version?: string };
  llm: { provider: ProviderName; model?: string; effort?: EffortLevel; timeoutMs: number };
  /** Hard limit for one piece of LLM-written code. */
  actionTimeoutMs: number;
  maxTurns: number;
  /** Custom goal from --goal; replaces the built-in curriculum. */
  goal?: string;
  /** --until <milestone id>: end the run once that milestone is done. */
  until?: string;
  /** --from <milestone id>: start at this milestone (earlier ones count as done), for testing a late one. */
  from?: string;
  viewer: boolean;
  viewerPort: number;
  /** --follow: the viewer's camera follows the bot instead of the mouse-driven orbit camera. */
  viewerCamera: 'orbit' | 'follow';
  /** --steady-camera: with --follow, the steadier chase camera made for timelapses. */
  viewerSteady: boolean;
  /** VIEWER_CAMERA_LOG: with --follow, a file to log the camera to (one JSON line a step; see startViewer). */
  viewerCameraLog?: string;
  dataDir: string;
  skillsDir: string;
  /** --fresh: ignore saved progress and start over. */
  fresh: boolean;
  /** --no-reflexes turns the reflex behaviours off (death bookkeeping stays on). */
  reflexes: boolean;
  /** Reconnect after the server drops the bot (restart, kick, network), with a growing wait; --no-reconnect turns it off. */
  reconnect: boolean;
}

export class ConfigError extends Error {}

const HELP = `Usage: npm start -- [options]

Options:
  --goal "<text>"      Custom goal instead of the built-in curriculum. If it names an
                       amount of an item (e.g. "collect 10 cobblestone") it is checked
                       in code; otherwise the run ends at --max-turns.
  --max-turns <n>      Stop after n turns (default 200).
  --until <milestone>  Stop once this milestone is done, e.g. stone_pickaxe or iron_pickaxe
                       (default: the whole curriculum, up to the Ender Dragon).
  --from <milestone>   Start at this milestone, counting the earlier ones as done (to test a
                       late milestone with items given by hand).
  --viewer             Start prismarine-viewer at http://localhost:VIEWER_PORT (default 3007).
  --follow             With --viewer: a chase camera that follows the bot (no mouse control).
  --steady-camera      With --follow: turn and glide more slowly (for timelapses, a frame a second).
  --provider <name>    claude-agent-sdk (default) or scripted (offline smoke test, no LLM).
  --fresh              Ignore saved progress and start over.
  --no-reflexes        Turn off the reflex layer (fight/flee, eat, lava, water, falls,
                       shelter during usage pauses). For comparison runs.
  --no-reconnect       Exit when the server drops the bot, instead of reconnecting
                       (after 5 s, then up to 2 minutes apart; progress carries on).
  -h, --help           Show this help.
`;

function num(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new ConfigError(`${name} must be a positive number, got "${value}"`);
  return n;
}

const EFFORTS: EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export function loadConfig(argv = process.argv.slice(2), env = process.env): Config {
  const { values } = parseArgs({
    args: argv,
    options: {
      goal: { type: 'string' },
      'max-turns': { type: 'string' },
      until: { type: 'string' },
      from: { type: 'string' },
      viewer: { type: 'boolean', default: false },
      follow: { type: 'boolean', default: false },
      'steady-camera': { type: 'boolean', default: false },
      provider: { type: 'string' },
      fresh: { type: 'boolean', default: false },
      'no-reflexes': { type: 'boolean', default: false },
      'no-reconnect': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    allowPositionals: false,
    strict: true,
  });
  if (values.help) {
    console.log(HELP);
    process.exit(0);
  }

  const provider = (values.provider ?? env.LLM_PROVIDER ?? 'claude-agent-sdk') as ProviderName;
  if (provider !== 'claude-agent-sdk' && provider !== 'scripted') {
    throw new ConfigError(`Unknown provider "${provider}" (expected claude-agent-sdk or scripted)`);
  }
  const effort = env.LLM_EFFORT as EffortLevel | undefined;
  if (effort && !EFFORTS.includes(effort)) {
    throw new ConfigError(`LLM_EFFORT must be one of ${EFFORTS.join(', ')}`);
  }
  const dataDir = path.resolve(env.DATA_DIR || './data');

  return {
    mc: {
      host: env.MC_HOST || 'localhost',
      port: num(env.MC_PORT, 25565, 'MC_PORT'),
      username: env.MC_USERNAME || 'Agent',
      version: env.MC_VERSION || undefined,
    },
    llm: {
      provider,
      model: env.LLM_MODEL || 'claude-opus-5-5',
      effort: effort ?? 'medium',
      timeoutMs: num(env.LLM_TIMEOUT_MS, 300_000, 'LLM_TIMEOUT_MS'),
    },
    actionTimeoutMs: num(env.ACTION_TIMEOUT_MS, 60_000, 'ACTION_TIMEOUT_MS'),
    maxTurns: num(values['max-turns'], 200, '--max-turns'),
    goal: values.goal?.trim() || undefined,
    until: values.until?.trim() || undefined,
    from: values.from?.trim() || undefined,
    viewer: Boolean(values.viewer),
    viewerPort: num(env.VIEWER_PORT, 3007, 'VIEWER_PORT'),
    viewerCamera: values.follow ? 'follow' : 'orbit',
    viewerSteady: Boolean(values['steady-camera']),
    viewerCameraLog: env.VIEWER_CAMERA_LOG ? path.resolve(env.VIEWER_CAMERA_LOG) : undefined,
    dataDir,
    skillsDir: path.resolve(env.SKILLS_DIR || './skills'),
    fresh: Boolean(values.fresh),
    reflexes: !values['no-reflexes'],
    reconnect: !values['no-reconnect'],
  };
}

/**
 * The agent must run on the user's Claude subscription. An API key in the environment would
 * silently switch billing to the API, so refuse to start.
 */
export function assertSubscriptionAuth(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const) {
    if (env[name] && env[name]!.trim() !== '') {
      throw new ConfigError(
        `${name} is set. This agent uses your Claude subscription (claude login or ` +
          `CLAUDE_CODE_OAUTH_TOKEN from \`claude setup-token\`), and ${name} would bill the API ` +
          `instead. Unset it (check your shell profile and .env) and try again.`,
      );
    }
  }
}
