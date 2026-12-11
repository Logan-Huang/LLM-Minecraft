// Validates the model's reply: one JSON object {thought, code, subgoal?, skills?}.

export interface Action {
  thought: string;
  code: string;
  /** Optional short name for the step being worked on (the LLM's subgoal). */
  subgoal?: string;
  /** New or updated learned skills, as sent; the skill library validates them. */
  skills?: unknown;
}

export type ParseResult = { ok: true; action: Action } | { ok: false; error: string };

function stripFences(text: string): string {
  const fenced = /```(?:json|javascript|js)?\s*\n([\s\S]*?)\n?```/i.exec(text);
  return fenced ? fenced[1]! : text;
}

export function parseAction(raw: string): ParseResult {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, error: 'Empty reply' };
  let text = stripFences(raw.trim()).trim();
  if (!text.startsWith('{')) {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) return { ok: false, error: 'Reply contains no JSON object' };
    text = text.slice(start, end + 1);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `Invalid JSON: ${(err as Error).message}` };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, error: 'Top-level JSON value must be an object' };
  }
  const v = value as Record<string, unknown>;
  if (typeof v.thought !== 'string') return { ok: false, error: '"thought" must be a string' };
  if (typeof v.code !== 'string' || !v.code.trim()) return { ok: false, error: '"code" must be a non-empty string' };
  if (v.subgoal !== undefined && v.subgoal !== null && typeof v.subgoal !== 'string') {
    return { ok: false, error: '"subgoal" must be a string when present' };
  }
  const subgoal = typeof v.subgoal === 'string' && v.subgoal.trim() ? v.subgoal.trim().slice(0, 120) : undefined;
  const skills = v.skills === undefined || v.skills === null || (Array.isArray(v.skills) && v.skills.length === 0) ? undefined : v.skills;
  return { ok: true, action: { thought: v.thought.trim(), code: v.code, subgoal, ...(skills !== undefined ? { skills } : {}) } };
}
