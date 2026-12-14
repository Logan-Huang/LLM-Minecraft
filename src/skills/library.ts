// The learned skill library: functions the model writes for itself, kept across turns and runs.
//
// A skill arrives in a reply's "skills" field as {name, params, description, keywords, code}. It is
// checked like any action code (sandbox rules, syntax) and is callable straight away, in the same
// reply's code. It is written to disk only once a call to it finishes without an error, so code that
// never worked doesn't pile up in the library. On disk every skill is a readable `skills/<name>.js`
// holding the function itself (edit it if you like; it is reloaded at start), with its description
// and call statistics in `skills/library.json`.
//
// Retrieval is by keyword: each turn the goal, the subgoal and the last error are matched against
// the skills' names, keywords and descriptions, and the best few are listed in the prompt. The rest
// can be found from code with findSkills("words").

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as acorn from 'acorn';
import { instrument } from '../sandbox/instrument.js';
import { SKILL_SUFFIX, skillPrefix, type SandboxSkill } from '../sandbox/runner.js';
import { log } from '../log/logger.js';

export interface SkillStats {
  calls: number;
  ok: number;
  failed: number;
  /** Failures since the last success. */
  failStreak: number;
  lastError?: string;
  lastUsedTurn?: number;
}

export interface LearnedSkill extends SandboxSkill {
  description: string;
  keywords: string[];
  /** verified: a call to this version succeeded and it is on disk. new: not yet. */
  status: 'verified' | 'new';
  version: number;
  createdAt: string;
  updatedAt: string;
  /** Milestone it was written during. */
  milestone?: string;
  /** Turn of the last definition in this session (for showing a fresh skill in the next prompt). */
  definedTurn?: number;
  stats: SkillStats;
}

export type DefineResult = { ok: true; skill: LearnedSkill; replaced: boolean; unchanged?: boolean } | { ok: false; name: string; error: string };

const NAME_RE = /^[a-z][A-Za-z0-9]{2,39}$/;
const MAX_BODY = 8000;
const MAX_PER_REPLY = 3;
const INDEX_FILE = 'library.json';

/** Globals of the sandbox besides the skills, which a learned skill must not shadow. */
export const SANDBOX_GLOBALS = [
  'bot', 'mcData', 'Vec3', 'goals', 'sleep', 'log', 'console', 'skills', 'findSkills',
  'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'remember', 'forget', 'recall',
];

export class SkillLibrary {
  private readonly skills = new Map<string, LearnedSkill>();
  private readonly reserved: Set<string>;
  private dirty = false;

  /**
   * @param dir where skills are saved; null keeps them in memory only (tests, --no-skill-saving)
   * @param reservedNames names learned skills may not take (the built-in skills)
   */
  constructor(
    readonly dir: string | null,
    reservedNames: Iterable<string> = [],
  ) {
    this.reserved = new Set([...reservedNames, ...SANDBOX_GLOBALS, ...Object.getOwnPropertyNames(globalThis)]);
  }

  /** Read the library from disk. Unreadable files are skipped with a warning. */
  load(): this {
    if (!this.dir || !existsSync(this.dir)) return this;
    let meta: Record<string, Partial<LearnedSkill>> = {};
    const indexPath = path.join(this.dir, INDEX_FILE);
    if (existsSync(indexPath)) {
      try {
        meta = (JSON.parse(readFileSync(indexPath, 'utf8')) as { skills?: Record<string, Partial<LearnedSkill>> }).skills ?? {};
      } catch (err) {
        log.warn(`Could not read ${indexPath} (${(err as Error).message}); descriptions and statistics start over`);
      }
    }
    for (const file of readdirSync(this.dir).filter((f) => f.endsWith('.js')).sort()) {
      const full = path.join(this.dir, file);
      const parsed = parseSkillFile(readFileSync(full, 'utf8'));
      if ('error' in parsed) {
        log.warn(`Skipping learned skill ${file}: ${parsed.error}`);
        continue;
      }
      const problem = this.checkName(parsed.name) ?? checkCode(parsed.name, parsed.params, parsed.body);
      if (problem) {
        log.warn(`Skipping learned skill ${file}: ${problem}`);
        continue;
      }
      const m = meta[parsed.name] ?? {};
      const now = new Date().toISOString();
      this.skills.set(parsed.name, {
        ...parsed,
        description: typeof m.description === 'string' && m.description ? m.description : '(no description)',
        keywords: Array.isArray(m.keywords) ? m.keywords.filter((k): k is string => typeof k === 'string') : [],
        status: 'verified',
        version: typeof m.version === 'number' ? m.version : 1,
        createdAt: m.createdAt ?? now,
        updatedAt: m.updatedAt ?? now,
        milestone: m.milestone,
        stats: { calls: 0, ok: 0, failed: 0, failStreak: 0, ...(m.stats ?? {}), lastUsedTurn: undefined },
      });
    }
    if (this.skills.size) log.info(`Loaded ${this.skills.size} learned skill(s) from ${this.dir}`);
    return this;
  }

  get size(): number {
    return this.skills.size;
  }

  all(): LearnedSkill[] {
    return [...this.skills.values()];
  }

  get(name: string): LearnedSkill | undefined {
    return this.skills.get(name);
  }

  /** What the sandbox needs to define the skills. */
  sandboxSkills(): SandboxSkill[] {
    return this.all().map(({ name, params, body }) => ({ name, params, body }));
  }

  /** Validate and add (or replace) skills from a reply. At most three per reply. */
  defineAll(raw: unknown, meta: { turn: number; milestone?: string }): DefineResult[] {
    if (raw === undefined || raw === null) return [];
    const list = Array.isArray(raw) ? raw : [raw];
    const out: DefineResult[] = [];
    for (const [i, item] of list.entries()) {
      if (i >= MAX_PER_REPLY) {
        out.push({ ok: false, name: String((item as { name?: unknown })?.name ?? `#${i + 1}`), error: `at most ${MAX_PER_REPLY} skills per reply` });
        continue;
      }
      out.push(this.define(item, meta));
    }
    return out;
  }

  define(raw: unknown, meta: { turn: number; milestone?: string }): DefineResult {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, name: '?', error: 'a skill must be an object {name, params, description, keywords, code}' };
    const r = raw as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name.trim() : '';
    const fail = (error: string): DefineResult => ({ ok: false, name: name || '?', error });
    const nameProblem = this.checkName(name);
    if (nameProblem) return fail(nameProblem);
    const params = Array.isArray(r.params) ? r.params.map(String).join(', ') : typeof r.params === 'string' ? r.params.trim() : r.params === undefined || r.params === null ? '' : null;
    if (params === null) return fail('"params" must be a string such as "count = 1, fuel = \'coal\'"');
    if (params.length > 200 || /[\n\r]/.test(params)) return fail('"params" must be one line of at most 200 characters');
    const body = typeof r.code === 'string' ? r.code : typeof r.body === 'string' ? r.body : '';
    if (!body.trim()) return fail('"code" (the function body) must be a non-empty string');
    if (body.length > MAX_BODY) return fail(`the code is ${body.length} characters; keep a skill under ${MAX_BODY} (split it into smaller skills)`);
    const description = typeof r.description === 'string' ? r.description.trim().replace(/\s+/g, ' ') : '';
    if (!description) return fail('"description" is required: one line on what it does and what it needs');
    const keywords = (Array.isArray(r.keywords) ? r.keywords : typeof r.keywords === 'string' ? r.keywords.split(/[,\s]+/) : [])
      .filter((k): k is string => typeof k === 'string' && k.trim() !== '')
      .map((k) => k.trim().toLowerCase().slice(0, 30))
      .slice(0, 12);
    const codeProblem = checkCode(name, params, body);
    if (codeProblem) return fail(codeProblem);

    const prev = this.skills.get(name);
    // The same definition sent again (a planner sends a skill along with code that calls it whenever
    // the message does not list it): kept as it is, with its record of calls. Recording 68's bot had
    // getIronIngots sent with every blaze-rods turn in the Nether, where the message lists the skills
    // for the goal at hand: 13 new versions in 15 minutes, each starting its record over.
    if (prev && prev.params === params && prev.body === body && prev.description === description.slice(0, 240)) return { ok: true, skill: prev, replaced: false, unchanged: true };
    const now = new Date().toISOString();
    const skill: LearnedSkill = {
      name,
      params,
      body,
      description: description.slice(0, 240),
      keywords,
      status: 'new',
      version: (prev?.version ?? 0) + 1,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
      milestone: meta.milestone ?? prev?.milestone,
      definedTurn: meta.turn,
      // A new version starts a new record of calls; the old one's numbers no longer apply.
      stats: { calls: 0, ok: 0, failed: 0, failStreak: 0 },
    };
    this.skills.set(name, skill);
    return { ok: true, skill, replaced: prev !== undefined };
  }

  /**
   * Record a finished call. Returns 'saved' the first time a version succeeds (it is then written to
   * disk), otherwise undefined.
   */
  recordResult(name: string, ok: boolean, error: string | undefined, turn: number): 'saved' | undefined {
    const s = this.skills.get(name);
    if (!s) return undefined;
    s.stats.calls += 1;
    s.stats.lastUsedTurn = turn;
    if (ok) {
      s.stats.ok += 1;
      s.stats.failStreak = 0;
    } else {
      s.stats.failed += 1;
      s.stats.failStreak += 1;
      s.stats.lastError = error?.slice(0, 300);
    }
    this.dirty = true;
    if (ok && s.status === 'new') {
      s.status = 'verified';
      this.writeSkill(s);
      return 'saved';
    }
    return undefined;
  }

  /** Save statistics (once per turn). */
  flush(): void {
    if (!this.dirty || !this.dir) return;
    this.dirty = false;
    this.writeIndex();
  }

  /** Skills ranked by how well they match the query (best first); only those that match at all. */
  search(query: string, limit = 10, milestone?: string): LearnedSkill[] {
    const q = [...new Set(tokens(query))];
    if (!q.length) return [];
    const docs = this.all().map((s) => ({ s, f: skillTokens(s) }));
    const df = new Map<string, number>();
    for (const { f } of docs) for (const t of new Set([...f.name, ...f.keywords, ...f.description])) df.set(t, (df.get(t) ?? 0) + 1);
    const n = docs.length;
    const scored = docs.map(({ s, f }) => {
      let score = 0;
      for (const t of q) {
        const w = f.name.has(t) ? 3 : f.keywords.has(t) ? 2 : f.description.has(t) ? 1 : 0;
        if (w) score += w * Math.log(1 + n / (df.get(t) ?? 1));
      }
      if (score > 0 && milestone && s.milestone === milestone) score += 0.5;
      const reliability = (s.stats.ok + 1) / (s.stats.calls + 2);
      return { s, score: score * (0.5 + reliability) };
    });
    return scored
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name))
      .slice(0, limit)
      .map((x) => x.s);
  }

  /**
   * The learned skills to list in a turn's prompt: ones defined or used in the last few turns (so a
   * fresh skill is visible), then the best matches for the query, up to `limit`. A small library is
   * shown whole.
   */
  forPrompt(query: string, opts: { turn: number; milestone?: string; limit?: number }): LearnedSkill[] {
    const limit = opts.limit ?? 8;
    const all = this.all();
    const ranked = this.search(query, all.length, opts.milestone);
    if (all.length <= limit) {
      const rest = all.filter((s) => !ranked.includes(s)).sort((a, b) => a.name.localeCompare(b.name));
      return [...ranked, ...rest];
    }
    const recent = all
      .filter((s) => (s.definedTurn ?? -99) >= opts.turn - 5 || (s.stats.lastUsedTurn ?? -99) >= opts.turn - 5)
      .sort((a, b) => Math.max(b.definedTurn ?? 0, b.stats.lastUsedTurn ?? 0) - Math.max(a.definedTurn ?? 0, a.stats.lastUsedTurn ?? 0))
      .slice(0, Math.ceil(limit / 2));
    const out = [...recent];
    for (const s of ranked) {
      if (out.length >= limit) break;
      if (!out.includes(s)) out.push(s);
    }
    return out;
  }

  /** One prompt line per skill. */
  static describe(skills: LearnedSkill[]): string {
    return skills.map((s) => `- ${s.name}(${s.params}) — ${s.description} [${SkillLibrary.record(s)}]`).join('\n');
  }

  static record(s: LearnedSkill): string {
    const st = s.stats;
    if (s.status === 'new') {
      if (st.calls === 0) return 'new: saved to the library once a call succeeds';
      return `new, failed ${st.failed} of ${st.calls} calls${st.lastError ? `; last error: ${clip(st.lastError, 120)}` : ''}`;
    }
    if (st.calls === 0) return 'saved; not used yet this run';
    const streak = st.failStreak >= 2 ? `; failed the last ${st.failStreak} times: ${clip(st.lastError ?? '', 120)}` : '';
    return `worked ${st.ok} of ${st.calls} calls${streak}`;
  }

  private checkName(name: string): string | undefined {
    if (!NAME_RE.test(name)) return `"${name}" is not a valid skill name: use camelCase letters and digits, 3 to 40 characters, starting with a lowercase letter`;
    if (this.reserved.has(name)) return `"${name}" is taken by a built-in skill or global; choose another name`;
    return undefined;
  }

  private writeSkill(s: LearnedSkill): void {
    if (!this.dir) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      const body = dedent(s.body.replace(/^\n+|\s+$/g, ''))
        .split('\n')
        .map((l) => (l ? `  ${l}` : l))
        .join('\n');
      const text =
        `// Learned skill, written by the agent's model and saved after a call to it succeeded.\n` +
        `// You can edit this file; skills are reloaded when the agent starts. Description and statistics\n` +
        `// are in ${INDEX_FILE}.\n` +
        `async function ${s.name}(${s.params}) {\n${body}\n}\n`;
      atomicWrite(path.join(this.dir, `${s.name}.js`), text);
      this.writeIndex();
      log.goal(`Learned skill saved: ${s.name}(${s.params}) (version ${s.version})`);
    } catch (err) {
      log.warn(`Could not save learned skill ${s.name}: ${(err as Error).message}`);
    }
  }

  private writeIndex(): void {
    if (!this.dir) return;
    const skills: Record<string, unknown> = {};
    for (const s of this.all()) {
      if (s.status !== 'verified') continue;
      const { lastUsedTurn: _unused, ...stats } = s.stats;
      skills[s.name] = {
        description: s.description,
        keywords: s.keywords,
        params: s.params,
        version: s.version,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        milestone: s.milestone,
        stats,
      };
    }
    try {
      mkdirSync(this.dir, { recursive: true });
      atomicWrite(path.join(this.dir, INDEX_FILE), JSON.stringify({ version: 1, skills }, null, 2));
    } catch (err) {
      log.warn(`Could not save ${INDEX_FILE}: ${(err as Error).message}`);
    }
  }
}

/** Syntax and sandbox rules, exactly as the sandbox will compile it. */
function checkCode(name: string, params: string, body: string): string | undefined {
  const inst = instrument(body, skillPrefix(name, params), SKILL_SUFFIX);
  return inst.ok ? undefined : inst.error;
}

/** Read `async function name(params) { body }` back from a skill file. */
export function parseSkillFile(source: string): SandboxSkill | { error: string } {
  let ast: acorn.Program;
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  } catch (err) {
    return { error: `syntax error: ${(err as Error).message}` };
  }
  const fn = ast.body.find((n) => n.type === 'FunctionDeclaration') as acorn.FunctionDeclaration | undefined;
  if (!fn || !fn.async || !fn.id) return { error: 'expected one `async function name(...) { ... }`' };
  const params = fn.params.length ? source.slice(fn.params[0]!.start, fn.params.at(-1)!.end) : '';
  const body = dedent(source.slice(fn.body.start + 1, fn.body.end - 1).replace(/^\n/, '').replace(/\n\s*$/, ''));
  return { name: fn.id.name, params: params.replace(/\s*\n\s*/g, ' '), body };
}

/** Remove the indentation all non-blank lines share. */
function dedent(text: string): string {
  const lines = text.split('\n');
  const indents = lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length);
  const cut = indents.length ? Math.min(...indents) : 0;
  return cut ? lines.map((l) => l.slice(Math.min(cut, /^[ \t]*/.exec(l)![0].length))).join('\n') : text;
}

function atomicWrite(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

// --- keyword matching -------------------------------------------------------------------------

const STOP = new Set(
  'the a an and or of to in on for with from by at it its is are be get got make made some more any one up into then if use using new this that my your all as do does not no can will out when than there here go'.split(' '),
);

/** Words of a text, lowercased, camelCase and snake_case split, with simple plural/-ing endings removed. */
export function tokens(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOP.has(t))
    .map(stem);
}

function stem(t: string): string {
  if (t.length > 4 && t.endsWith('ies')) return `${t.slice(0, -3)}y`;
  if (t.length > 5 && t.endsWith('ing')) return t.slice(0, -3);
  if (t.length > 4 && /(sh|ch|x|ss)es$/.test(t)) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  if (t.length > 4 && t.endsWith('ed')) return t.slice(0, -2);
  return t;
}

function skillTokens(s: LearnedSkill): { name: Set<string>; keywords: Set<string>; description: Set<string> } {
  return {
    name: new Set(tokens(s.name)),
    keywords: new Set(s.keywords.flatMap((k) => tokens(k))),
    description: new Set(tokens(s.description)),
  };
}
