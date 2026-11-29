import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';
import { root } from './helpers/exports.js';

// Every @example in src/'s TSDoc typechecks as a user's code would, against src/ through the
// editor config's paths (milestone 6, T5). Agents read the declarations more than the README
// (decision 0048), so an example there is what they copy, and a wrong one misleads more than a
// missing one. Each is a ```ts block that imports what it uses, or declares it with `declare`.

interface Example {
  /** Where it is, as `src/file.ts:line`. */
  readonly at: string;
  readonly code: string;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}

/** The @example blocks in one file's doc comments, each with the line its fence opens on. */
function examplesIn(file: string): Example[] {
  const text = readFileSync(file, 'utf8');
  const found: Example[] = [];
  for (const comment of text.matchAll(/\/\*\*[\s\S]*?\*\//g)) {
    const startLine = text.slice(0, comment.index).split('\n').length;
    const lines = comment[0].split('\n').map((line) => line.replace(/^\s*\*? ?/, ''));
    lines.forEach((line, i) => {
      if (!line.trimStart().startsWith('@example')) return;
      const at = `${relative(root, file)}:${String(startLine + i)}`;
      const open = lines[i + 1]?.trim();
      if (open !== '```ts') throw new Error(`${at}: an @example must open a \`\`\`ts block`);
      const end = lines.findIndex((l, j) => j > i + 1 && l.trim() === '```');
      if (end < 0) throw new Error(`${at}: the @example's block never closes`);
      found.push({ at, code: lines.slice(i + 2, end).join('\n') });
    });
  }
  return found;
}

const examples = sourceFiles(join(root, 'src')).flatMap(examplesIn);

// Inside the repo's node_modules, so `vitest` and Node's types resolve from an example as they
// would in a user's project, and ignored by git, the linter and the editor config.
const dir = join(root, 'node_modules', '.cache', 'troupe-examples');
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const files = examples.map((example, i) => {
  const file = join(dir, `example-${String(i)}.ts`);
  // `export {}` makes each one a module, so two examples' names never clash.
  writeFileSync(file, `${example.code}\nexport {};\n`);
  return file;
});

/** Every example's diagnostics, from one program: building one takes most of a second. */
function diagnostics(): Map<string, string[]> {
  const configPath = `${root}tsconfig.json`;
  const config = ts.readConfigFile(configPath, (path) => ts.sys.readFile(path));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  // An example shows one thing, and may define what it doesn't go on to use.
  const options = {
    ...parsed.options,
    noEmit: true,
    noUnusedLocals: false,
    noUnusedParameters: false,
  };
  const prog = ts.createProgram(files, options);
  return new Map(
    files.map((file) => [
      file,
      ts.getPreEmitDiagnostics(prog, prog.getSourceFile(file)).map((d) => {
        const line =
          d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line : 0;
        return `line ${String(line + 1)}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`;
      }),
    ]),
  );
}

describe('TSDoc examples', () => {
  it('finds them', () => {
    expect(examples.length).toBeGreaterThan(10);
  });

  // Building the program takes a few seconds on CI's runners, as the README's test says.
  it('typecheck, with the editor config’s strict options', { timeout: 60_000 }, () => {
    const found = diagnostics();
    const failing = examples.flatMap((example, i) => {
      const problems = found.get(files[i] ?? '') ?? [];
      return problems.length === 0 ? [] : [`${example.at}\n  ${problems.join('\n  ')}`];
    });
    expect(failing).toEqual([]);
  });
});
