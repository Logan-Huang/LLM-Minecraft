// Small console logger with colored, tagged lines. Structured per-turn data goes to JSONL (see turnLog.ts).

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const codes = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
} as const;
type Color = keyof typeof codes;

function paint(color: Color, text: string): string {
  return useColor ? `${codes[color]}${text}${codes.reset}` : text;
}

function stamp(): string {
  return paint('dim', new Date().toISOString().slice(11, 19));
}

function fmt(args: unknown[]): string {
  return args
    .map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.stack ?? a.message : safeJson(a)))
    .join(' ');
}

export function safeJson(value: unknown, maxLen = 2000): string {
  try {
    const s = JSON.stringify(value);
    if (s === undefined) return String(value);
    return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
  } catch {
    return String(value);
  }
}

function line(tag: string, color: Color, args: unknown[]): void {
  console.log(`${stamp()} ${paint(color, tag.padEnd(6))} ${fmt(args)}`);
}

// With DEBUG off, the last debug lines are still kept (formatted only if asked for), so a death can
// be looked into afterwards: run 20 (recording 26) went from 13 to 2 health in six seconds fighting
// zombies at y 14, and the log said only which reflexes ran.
const RECENT_MAX = 600;
const recent: Array<{ t: number; args: unknown[] }> = [];

export const log = {
  info: (...a: unknown[]) => line('info', 'blue', a),
  warn: (...a: unknown[]) => line('warn', 'yellow', a),
  error: (...a: unknown[]) => line('error', 'red', a),
  debug: (...a: unknown[]) => {
    if (process.env.DEBUG) line('debug', 'dim', a);
    else {
      recent.push({ t: Date.now(), args: a });
      if (recent.length > RECENT_MAX) recent.splice(0, recent.length - RECENT_MAX);
    }
  },
  /** Print the debug lines kept since the last dump (none with DEBUG on: they were printed already). */
  dumpRecentDebug: (why: string, seconds = 30) => {
    const since = Date.now() - seconds * 1000;
    const lines = recent.filter((r) => r.t >= since);
    recent.length = 0;
    if (!lines.length) return;
    line('debug', 'dim', [`--- the last ${seconds} s of debug lines before ${why} ---`]);
    for (const r of lines) console.log(`${paint('dim', new Date(r.t).toISOString().slice(11, 23))} ${paint('dim', 'debug ')} ${fmt(r.args)}`);
    line('debug', 'dim', ['--- end of the kept debug lines ---']);
  },
  turn: (...a: unknown[]) => line('turn', 'magenta', a),
  llm: (...a: unknown[]) => line('llm', 'cyan', a),
  act: (...a: unknown[]) => line('act', 'green', a),
  fail: (...a: unknown[]) => line('fail', 'red', a),
  goal: (...a: unknown[]) => line('goal', 'yellow', a),
  reflex: (...a: unknown[]) => line('reflex', 'yellow', a),
};

export type Logger = typeof log;
