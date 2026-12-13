import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// An inner `function` is hoisted, a `const` is not: called before a const it uses is declared, it
// throws "Cannot access ... before initialization". killBlazes called blazeLoop() before declaring
// witherSkeletonWithin, and side run 2's bot, walled in by a spawner with no bow, failed three turns
// at once on that, was sent to "move on" and climbed out among as many as 13 blazes. TypeScript does
// not see it.

/** [file, function, line of first call, consts it uses that are declared between that call and it]. */
export function usedBeforeDeclared(file: string, src: string): Array<[string, string, number, string[]]> {
  const lines = src.split('\n');
  const code = (l: string) => !/^\s*(\/\/|\*|\/\*)/.test(l);
  const found: Array<[string, string, number, string[]]> = [];
  lines.forEach((line, i) => {
    const m = /^(\s+)(?:async )?function (\w+)\(/.exec(line);
    if (!m) return;
    const ind = m[1]!;
    const name = m[2]!;
    // Calls of it earlier in the same enclosing function (back to the line that opens it).
    let first = -1;
    for (let j = i - 1; j >= 0; j--) {
      const l = lines[j]!;
      if (l.trim() && l.length - l.trimStart().length < ind.length && /function|=>\s*\{$/.test(l)) break;
      if (code(l) && new RegExp(`\\b${name}\\(`).test(l) && !/^\s*(?:async )?function/.test(l)) first = j;
    }
    if (first < 0) return;
    const decl = new RegExp(`^${ind}(?:const|let) (\\w+)`);
    const later = lines.slice(first, i).map((l) => decl.exec(l)?.[1]).filter((n): n is string => !!n);
    let end = i + 1;
    while (end < lines.length && !new RegExp(`^${ind}\\}`).test(lines[end]!)) end++;
    const body = lines.slice(i, end).filter(code).join('\n');
    const used = later.filter((n) => new RegExp(`\\b${n}\\b`).test(body));
    if (used.length) found.push([file, name, first + 1, used]);
  });
  return found;
}

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? tsFiles(path.join(dir, d.name)) : d.name.endsWith('.ts') ? [path.join(dir, d.name)] : []));
}

test('no inner function is called before a const it uses is declared', () => {
  const found = tsFiles('src').flatMap((f) => usedBeforeDeclared(f, fs.readFileSync(f, 'utf8')));
  assert.deepEqual(found, []);
});

test('the check finds the killBlazes case', () => {
  const src = [
    'export async function killBlazes() {',
    '  const a = 1;',
    '  try {',
    '    return await blazeLoop();',
    '  } finally {',
    '    a;',
    '  }',
    '  const witherSkeletonWithin = (r: number) => r < 20;',
    '  async function blazeLoop() {',
    '    return witherSkeletonWithin(20);',
    '  }',
    '}',
  ].join('\n');
  assert.deepEqual(usedBeforeDeclared('x.ts', src), [['x.ts', 'blazeLoop', 4, ['witherSkeletonWithin']]]);
});
