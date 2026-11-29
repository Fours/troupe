import { describe, expect, it } from 'vitest';
import {
  TARGETS,
  score,
  scoreFiles,
  survivors,
  table,
  total,
  type MutantOutcome,
} from '../../scripts/mutate.ts';

const ROOT = '/repo';

function mutant(file: string, status: string, line = 1, replacement = 'false'): MutantOutcome {
  return {
    fileName: `${ROOT}/${file}`,
    status,
    mutatorName: 'BooleanLiteral',
    replacement,
    location: { start: { line, column: 4 } },
  };
}

const ZERO = {
  killed: 0,
  timeout: 0,
  survived: 0,
  noCoverage: 0,
  compileError: 0,
  runtimeError: 0,
  ignored: 0,
};

describe('npm run mutate', () => {
  it('scores detected over valid, as Stryker does', () => {
    expect(score({ ...ZERO, killed: 6, timeout: 1, survived: 2, noCoverage: 1 })).toBe(70);
    // Mutants that never ran a test aren't valid, so they move no score.
    expect(score({ ...ZERO, killed: 3, compileError: 5, runtimeError: 2, ignored: 4 })).toBe(100);
    expect(score({ ...ZERO, killed: 2, survived: 1 })).toBe(66.66);
    expect(score(ZERO)).toBe(100);
  });

  it('scores each file and the target, and lists what survived in order', () => {
    const results = [
      mutant('src/timers.ts', 'Killed'),
      mutant('src/cell.ts', 'Survived', 40, 'a <=\n   b'),
      mutant('src/cell.ts', 'Killed'),
      mutant('src/cell.ts', 'NoCoverage', 12),
      mutant('src/cell.ts', 'CompileError'),
      mutant('src/timers.ts', 'Timeout'),
    ];
    const files = scoreFiles(results, ROOT);
    expect(files.map((file) => [file.file, file.score])).toEqual([
      ['src/cell.ts', 33.33],
      ['src/timers.ts', 100],
    ]);
    expect(files[0]).toMatchObject({ killed: 1, survived: 1, noCoverage: 1, compileError: 1 });
    expect(total(files)).toBe(60);
    expect(survivors(results, ROOT)).toEqual([
      { file: 'src/cell.ts', line: 12, column: 4, mutator: 'BooleanLiteral', replacement: 'false' },
      {
        file: 'src/cell.ts',
        line: 40,
        column: 4,
        mutator: 'BooleanLiteral',
        replacement: 'a <= b',
      },
    ]);
  });

  it('prints a row per file and the total', () => {
    const files = scoreFiles(
      [mutant('src/ask.ts', 'Killed'), mutant('src/ask.ts', 'Survived')],
      ROOT,
    );
    const lines = table('core', files).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toMatch(/^src\/ask\.ts\s+1\s+0\s+1\s+0\s+0\s+50\.00$/);
    expect(lines[2]).toMatch(/^core, all files\s+50\.00$/);
  });

  it('fails on a status it doesn’t know, rather than miscount it', () => {
    expect(() => scoreFiles([mutant('src/ask.ts', 'Pending')], ROOT)).toThrow(/Pending/);
  });

  it('mutates the invariants and the actor core, each with only its own tests', () => {
    expect(TARGETS.map((target) => [target.name, target.mutate])).toEqual([
      ['invariants', ['src/rehearsal/invariants.ts']],
      [
        'core',
        ['src/cell.ts', 'src/dispatcher.ts', 'src/supervision.ts', 'src/timers.ts', 'src/ask.ts'],
      ],
    ]);
    const core = TARGETS[1]?.tests ?? [];
    expect(core).toContain('test/supervision.test.ts');
    expect(core).toContain('test/testkit/kit.test.ts');
    expect(core).not.toContain('test/package.test.ts');
    expect(core.some((file) => file.startsWith('test/rehearsal/'))).toBe(false);
  });
});
