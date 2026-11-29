import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { root } from './helpers/exports.js';

const eslint = new ESLint({ cwd: root });

/** The severity a rule has for `file` under the repo's ESLint config: 0 off, 2 error. */
async function severity(file: string, rule: string): Promise<number> {
  const config = (await eslint.calculateConfigForFile(file)) as {
    rules?: Record<string, unknown>;
  };
  const setting = config.rules?.[rule];
  const level = Array.isArray(setting) ? (setting[0] as unknown) : setting;
  return level === undefined ? 0 : (level as number);
}

describe('lint config', () => {
  // A file under src/ outside src/node/, in each part of the package.
  const anywhere = [
    'src/system.ts',
    'src/persistence/memory.ts',
    'src/persistence/postgres/postgres.ts',
    'src/cluster/shard-memory.ts',
    'src/cluster/postgres/store.ts',
    'src/testkit/kit.ts',
  ];

  it('bans Node built-ins and Node globals in src/, except in src/node/', async () => {
    for (const file of anywhere) {
      expect(await severity(file, 'no-restricted-imports')).toBe(2);
      expect(await severity(file, 'no-restricted-globals')).toBe(2);
    }
    expect(await severity('src/node/sqlite/sqlite.ts', 'no-restricted-imports')).toBe(0);
    expect(await severity('src/node/sqlite/sqlite.ts', 'no-restricted-globals')).toBe(0);
  });

  it('still bans Date.now and Math.random in src/node/', async () => {
    for (const file of [...anywhere, 'src/node/sqlite/sqlite.ts']) {
      expect(await severity(file, 'no-restricted-properties')).toBe(2);
    }
  });

  it('bans Node built-ins and globals in the demo, and Date.now and Math.random in its domain', async () => {
    for (const file of ['demo/src/main.tsx', 'demo/src/domain/clock.ts']) {
      expect(await severity(file, 'no-restricted-imports')).toBe(2);
      expect(await severity(file, 'no-restricted-globals')).toBe(2);
    }
    expect(await severity('demo/src/domain/clock.ts', 'no-restricted-properties')).toBe(2);
    // The page reads real time, from animation frames.
    expect(await severity('demo/src/main.tsx', 'no-restricted-properties')).toBe(0);
    expect(await severity('demo/vite.config.ts', 'no-restricted-imports')).toBe(0);
  });

  it("applies the rules of hooks to the demo's React code", async () => {
    expect(await severity('demo/src/App.tsx', 'react-hooks/rules-of-hooks')).toBe(2);
  });

  it('holds every function in src/ to a complexity of 15, and nothing outside it', async () => {
    for (const file of [...anywhere, 'src/node/sqlite/sqlite.ts', 'src/rehearsal/plan.ts']) {
      const config = (await eslint.calculateConfigForFile(file)) as {
        rules?: Record<string, unknown>;
      };
      expect(config.rules?.complexity, file).toEqual([2, 15]);
    }
    expect(await severity('demo/src/main.tsx', 'complexity')).toBe(0);
  });

  it('fails a function in src/ with 16 paths through it, and passes one with 15', async () => {
    // The rule as the config sets it for src/, run on its own: the whole config would build a
    // TypeScript program for the snippet, which took 13 s on CI's runner under coverage.
    const config = (await eslint.calculateConfigForFile('src/rehearsal/plan.ts')) as {
      rules?: Record<string, Linter.RuleEntry>;
    };
    const complexity = config.rules?.complexity;
    expect(complexity).toBeDefined();
    const linter = new Linter({ configType: 'flat' });
    // A function with `ifs` ifs has ifs + 1 paths through it.
    const lint = (ifs: number): string[] => {
      const code = `export function f(n: number): number {\n${Array.from(
        { length: ifs },
        (_, i) => `  if (n === ${String(i)}) return ${String(i)};\n`,
      ).join('')}  return -1;\n}\n`;
      const messages = linter.verify(
        code,
        [
          {
            files: ['**/*.ts'],
            languageOptions: { parser: tseslint.parser },
            rules: { complexity },
          },
        ],
        'src/rehearsal/plan.ts',
      );
      return messages.map((m) => `${String(m.ruleId)}: ${m.message}`);
    };
    expect(lint(14)).toEqual([]);
    expect(lint(15)).toEqual([
      "complexity: Function 'f' has a complexity of 16. Maximum allowed is 15.",
    ]);
  });
});
