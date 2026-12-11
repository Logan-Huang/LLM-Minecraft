// Static checks and instrumentation for LLM-written code, before it runs in the vm sandbox.
//
// - Rejects references to things the sandbox must not touch (require, process, eval, Function,
//   constructor/__proto__ escapes, dynamic import, ...). Node's vm is not a security boundary, so
//   this is a guardrail against mistakes, not a defense against adversarial code.
// - Inserts a __tick() call at the top of every loop body, so synchronous infinite loops are
//   stopped by the deadline and loops that hog the event loop are caught early.

import * as acorn from 'acorn';
import * as walk from 'acorn-walk';

export const WRAPPER_PREFIX = '(async function __action__() {"use strict";\n';
export const WRAPPER_SUFFIX = '\n})';

const FORBIDDEN_IDENTIFIERS: Record<string, string> = {
  require: 'require() is not available; use the provided skills and globals',
  process: '`process` is not available',
  globalThis: '`globalThis` is not available',
  global: '`global` is not available',
  eval: 'eval() is not available',
  Function: 'the Function constructor is not available',
  module: '`module` is not available',
  exports: '`exports` is not available',
  __dirname: '`__dirname` is not available',
  __filename: '`__filename` is not available',
  Buffer: '`Buffer` is not available',
  fetch: 'network access is not available',
  XMLHttpRequest: 'network access is not available',
  WebSocket: 'network access is not available',
  WebAssembly: '`WebAssembly` is not available',
};

const FORBIDDEN_PROPERTIES = new Set([
  'constructor',
  '__proto__',
  'prototype',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  'caller',
  'callee',
]);

/** Strings that would only be written to reach around the checks above, e.g. bot['constructor']. */
const FORBIDDEN_STRINGS = new Set([...FORBIDDEN_PROPERTIES, 'require', 'process', 'eval', 'Function', 'globalThis']);

export type InstrumentResult = { ok: true; source: string } | { ok: false; error: string };

type AnyNode = acorn.Node & Record<string, any>;

/**
 * Check and instrument a function body. By default it is wrapped as the anonymous action function;
 * learned skills pass their own one-line prefix, e.g. `(async function smeltIron(count = 3) {"use strict";\n`.
 */
export function instrument(code: string, prefix = WRAPPER_PREFIX, suffix = WRAPPER_SUFFIX): InstrumentResult {
  if (typeof code !== 'string' || code.trim() === '') {
    return { ok: false, error: 'Code is empty' };
  }
  const source = prefix + code + suffix;
  let ast: acorn.Program;
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', locations: true });
  } catch (err) {
    const e = err as SyntaxError & { loc?: { line: number; column: number } };
    const where = e.loc ? ` (line ${e.loc.line - 1}, column ${e.loc.column + 1})` : '';
    return { ok: false, error: `SyntaxError: ${e.message.replace(/\s*\(\d+:\d+\)$/, '')}${where}` };
  }

  const problems: string[] = [];
  const inserts: Array<{ pos: number; text: string }> = [];
  const lineOf = (n: AnyNode) => (n.loc ? n.loc.start.line - 1 : 0);

  const tickBody = (body: AnyNode) => {
    if (body.type === 'BlockStatement') {
      inserts.push({ pos: body.start + 1, text: '__tick();' });
    } else {
      inserts.push({ pos: body.start, text: '{__tick();' });
      inserts.push({ pos: body.end, text: '}' });
    }
  };

  walk.full(ast, (node) => {
    const n = node as AnyNode;
    switch (n.type) {
      case 'Identifier': {
        const name: string = n.name;
        if (Object.hasOwn(FORBIDDEN_IDENTIFIERS, name)) {
          problems.push(`line ${lineOf(n)}: ${FORBIDDEN_IDENTIFIERS[name]}`);
        } else if (name.startsWith('__') && name !== '__action__') {
          problems.push(`line ${lineOf(n)}: identifiers starting with "__" are reserved`);
        }
        break;
      }
      case 'MemberExpression': {
        const prop = n.property as AnyNode;
        const key = !n.computed && prop.type === 'Identifier' ? prop.name : prop.type === 'Literal' ? String(prop.value) : null;
        if (key !== null && FORBIDDEN_PROPERTIES.has(key)) {
          problems.push(`line ${lineOf(n)}: access to ".${key}" is not allowed`);
        }
        break;
      }
      case 'Literal':
        if (typeof n.value === 'string' && FORBIDDEN_STRINGS.has(n.value)) {
          problems.push(`line ${lineOf(n)}: the string "${n.value}" is not allowed`);
        }
        break;
      case 'TemplateElement':
        if (FORBIDDEN_STRINGS.has(n.value?.cooked)) {
          problems.push(`line ${lineOf(n)}: the string "${n.value.cooked}" is not allowed`);
        }
        break;
      case 'ImportExpression':
        problems.push(`line ${lineOf(n)}: import() is not available`);
        break;
      case 'MetaProperty':
        problems.push(`line ${lineOf(n)}: ${n.meta.name}.${n.property.name} is not available`);
        break;
      case 'DebuggerStatement':
        problems.push(`line ${lineOf(n)}: debugger statements are not allowed`);
        break;
      case 'WhileStatement':
      case 'DoWhileStatement':
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
        tickBody(n.body as AnyNode);
        break;
      default:
        break;
    }
  });

  if (problems.length > 0) {
    return { ok: false, error: `Code rejected by sandbox: ${[...new Set(problems)].slice(0, 5).join('; ')}` };
  }

  let out = source;
  for (const ins of inserts.sort((a, b) => b.pos - a.pos)) {
    out = out.slice(0, ins.pos) + ins.text + out.slice(ins.pos);
  }
  return { ok: true, source: out };
}
