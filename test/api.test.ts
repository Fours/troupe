import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkReports, extractorConfig, lineDiff, REPORT_FOLDER } from '../scripts/api.ts';
import { ENTRY_POINTS } from '../scripts/entry-points.ts';
import { root } from './helpers/exports.js';

const pkg = JSON.parse(readFileSync(`${root}package.json`, 'utf8')) as {
  exports: Record<string, { types: string }>;
};

describe('the API report’s entry points', () => {
  it('are package.json’s exports, in its order, with the same declarations', () => {
    expect(ENTRY_POINTS.map((e) => e.subpath)).toEqual(Object.keys(pkg.exports));
    for (const entry of ENTRY_POINTS) {
      expect(`./${entry.types}`, entry.subpath).toBe(pkg.exports[entry.subpath]?.types);
    }
  });

  it('each have a config API Extractor accepts, and a committed report', () => {
    // API Extractor wants each entry point's declarations to exist, so a stand-in for each, in a
    // folder of this test's: nothing here waits on, or races, the build in dist/.
    const temp = mkdtempSync(join(tmpdir(), 'troupe-api-config-'));
    try {
      for (const entry of ENTRY_POINTS) {
        const types = join(temp, entry.types);
        mkdirSync(dirname(types), { recursive: true });
        writeFileSync(types, 'export {};\n');
      }
      for (const entry of ENTRY_POINTS) {
        const config = extractorConfig(entry, join(temp, 'dist'), temp);
        expect(config.mainEntryPointFilePath, entry.specifier).toBe(join(temp, entry.types));
        expect(existsSync(join(REPORT_FOLDER, entry.report)), entry.report).toBe(true);
      }
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});

describe('lineDiff', () => {
  it('lists the lines removed and added, in order', () => {
    expect(lineDiff('a\nb\nc', 'a\nB\nc\nd')).toEqual(['- b', '+ B', '+ d']);
    expect(lineDiff('same', 'same')).toEqual([]);
  });
});

// The core, built on its own into a folder of this test's, so nothing races the build that
// other tests run in dist/. Each case edits its declarations as a change to src/ would, and
// checks them against the committed report.
// Each test runs API Extractor on all of the core, which takes up to 6 s on CI's runners under
// coverage, past Vitest's default of 5.
describe('checking the core’s report', { timeout: 30_000 }, () => {
  const main = ENTRY_POINTS.filter((e) => e.subpath === '.');
  let dir = '';
  let dist = '';
  const originals = new Map<string, string>();

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'troupe-api-'));
    dist = join(dir, 'dist');
    execFileSync(
      process.execPath,
      [
        `${root}node_modules/typescript/bin/tsc`,
        '-p',
        `${root}tsconfig.build.json`,
        '--outDir',
        dist,
      ],
      { cwd: root, stdio: 'pipe' },
    );
    for (const file of ['index.d.ts', 'types.d.ts']) {
      originals.set(file, readFileSync(join(dist, file), 'utf8'));
    }
  }, 60_000);

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** The check's problems after replacing `from` with `to` in one of the built files. */
  function checkWith(file: string, from: string, to: string): string[] {
    const original = originals.get(file) ?? '';
    expect(original.split(from).length - 1, `${from} once in ${file}`).toBe(1);
    writeFileSync(join(dist, file), original.replace(from, to));
    try {
      return checkReports(dist, REPORT_FOLDER, main);
    } finally {
      writeFileSync(join(dist, file), original);
    }
  }

  it('passes on the build as it is', () => {
    expect(checkReports(dist, REPORT_FOLDER, main)).toEqual([]);
  });

  it('fails when an optional field becomes required', () => {
    const problems = checkWith('types.d.ts', 'askTimeoutMs?: number;', 'askTimeoutMs: number;');
    expect(problems).toContain('docs/api/troupe.api.md differs from the build:');
    expect(problems).toContain('-     askTimeoutMs?: number;');
    expect(problems).toContain('+     askTimeoutMs: number;');
  });

  it('fails when a parameter’s type changes', () => {
    const problems = checkWith(
      'types.d.ts',
      'readonly tell: (msg: M) => void;',
      'readonly tell: (msg: M | string) => void;',
    );
    expect(problems).toContain('+     readonly tell: (msg: M | string) => void;');
  });

  it('fails when an export is removed', () => {
    const problems = checkWith(
      'index.d.ts',
      'export { consoleLogger, silentLogger,',
      'export { silentLogger,',
    );
    expect(problems).toContain('- export function consoleLogger(level?: LogLevel): Logger;');
  });

  it('fails when a declaration no entry point exports changes', () => {
    // Timestamped is what SystemEvent is built from: API Extractor's own report leaves it out.
    const problems = checkWith('types.d.ts', 'readonly at: number;', 'readonly atMs: number;');
    expect(problems).toContain('-     readonly at: number;');
    expect(problems).toContain('+     readonly atMs: number;');
  });

  it('passes when only a TSDoc comment’s wording changes', () => {
    const problems = checkWith(
      'types.d.ts',
      "A handle for sending messages to one actor. It's the only way to reach an actor",
      'A handle that sends messages to one actor, and the only way to reach one',
    );
    expect(problems).toEqual([]);
  });
});
