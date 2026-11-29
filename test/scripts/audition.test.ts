// Milestone 6, T4: a run's folder holds the package and nothing from the repo, and the agent runs
// with the isolation the record describes (0048). The package here is a tarball of a fixture,
// packed offline, so the test needs no network and no build.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  TOOLS,
  claudeArgs,
  folderProblems,
  prepareFolder,
  readDenies,
  sandboxSettings,
  summarize,
  tarballFiles,
} from '../../scripts/audition.ts';

let work: string;
let tarball: string;
let dir: string;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), 'audition-test-'));
  const pkg = join(work, 'pkg');
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({
      name: '@kylewillett/troupe',
      version: '0.0.0-test',
      type: 'module',
      files: ['dist'],
    }),
  );
  writeFileSync(join(pkg, 'README.md'), '# fixture\n');
  writeFileSync(join(pkg, 'dist', 'index.js'), 'export const x = 1;\n');
  const packed = spawnSync('npm', ['pack', '--pack-destination', work], {
    cwd: pkg,
    encoding: 'utf8',
  });
  expect(packed.status, packed.stderr).toBe(0);
  tarball = join(work, 'kylewillett-troupe-0.0.0-test.tgz');
  dir = prepareFolder({ tarball, starter: [], parent: work });
}, 60_000);

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe('a run’s folder', () => {
  it('holds the package and nothing from the repo', () => {
    expect(readdirSync(dir).sort()).toEqual(['node_modules', 'package-lock.json', 'package.json']);
    expect(tarballFiles(tarball)).toEqual(['README.md', 'dist/index.js', 'package.json']);
    expect(folderProblems(dir, tarball)).toEqual([]);
  });

  it('is in the OS’s temp folder by default, outside the repo', () => {
    const fresh = prepareFolder({ tarball, starter: [] });
    try {
      expect(fresh.startsWith(process.cwd())).toBe(false);
      expect(folderProblems(fresh, tarball)).toEqual([]);
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  }, 60_000);

  it('is refused with anything from the repo in it or above it', () => {
    writeFileSync(join(dir, 'AGENTS.md'), '# not for agents in a run\n');
    mkdirSync(join(dir, 'docs'));
    writeFileSync(join(work, 'CLAUDE.md'), 'above the folder\n');
    try {
      const problems = folderProblems(dir, tarball).join('\n');
      expect(problems).toContain('AGENTS.md is from the repo');
      expect(problems).toContain("docs isn't the package or the starter");
      expect(problems).toContain('CLAUDE.md is above the folder');
    } finally {
      rmSync(join(dir, 'AGENTS.md'));
      rmSync(join(dir, 'docs'), { recursive: true });
      rmSync(join(work, 'CLAUDE.md'));
    }
    expect(folderProblems(dir, tarball)).toEqual([]);
  });

  it('is refused when the installed package isn’t the tarball’s', () => {
    const extra = join(dir, 'node_modules', '@kylewillett', 'troupe', 'AGENTS.md');
    writeFileSync(extra, 'planted\n');
    try {
      expect(folderProblems(dir, tarball).join('\n')).toContain('extra ["AGENTS.md"]');
    } finally {
      rmSync(extra);
    }
  });

  it('is refused inside the repo', () => {
    expect(folderProblems(process.cwd(), tarball).join('\n')).toContain('is inside the repo');
  });
});

describe('the agent', () => {
  const args = claudeArgs({
    dir: '/tmp/run',
    model: 'claude-haiku-5-5',
    prompt: 'a task',
    settings: '/s.json',
    budgetUsd: 5,
  });

  it('runs with none of its user’s customizations, and only the settings given', () => {
    for (const flag of [
      '--restricted',
      '--safe-mode',
      '--strict-mcp-config',
      '--no-session-persistence',
    ]) {
      expect(args).toContain(flag);
    }
    expect(args[args.indexOf('--settings') + 1]).toBe('/s.json');
    expect(args[args.indexOf('--model') + 1]).toBe('claude-haiku-5-5');
    expect(args[args.indexOf('--max-budget-usd') + 1]).toBe('5');
  });

  it('lets the file tools into the run’s own project folder, where long outputs are saved', () => {
    expect(args[args.indexOf('--add-dir') + 1]).toBe(`${homedir()}/.claude/projects/-tmp-run`);
  });

  it('has files and Bash, and no web tools or subagents', () => {
    expect(args[args.indexOf('--tools') + 1]).toBe(TOOLS.join(','));
    for (const tool of ['WebFetch', 'WebSearch', 'Agent', 'Task'])
      expect(TOOLS).not.toContain(tool);
  });

  const uid = String(process.getuid?.() ?? 0);

  it('runs Bash in a sandbox that reads nothing of home but Node, nothing of the temp folder or other Claude sessions’ but its own, writes only its own folders, and reaches only npm', () => {
    const settings = sandboxSettings(
      '/tmp/run',
      '/Users/someone',
      '/Users/someone/.nvm/v26',
      '/tmp/run-npm-cache',
      '/tmp',
      (folder) =>
        ({
          '/Users/someone': ['.ssh', '.claude', 'code'],
          '/Users/someone/.claude': ['projects', 'settings.json'],
          '/Users/someone/.claude/projects': ['-Users-someone-code'],
        })[folder] ?? [],
    ) as {
      sandbox: {
        enabled: boolean;
        failIfUnavailable: boolean;
        allowUnsandboxedCommands: boolean;
        network: { allowedDomains: string[]; allowLocalBinding: boolean };
        filesystem: { denyRead: string[]; allowRead: string[]; allowWrite: string[] };
      };
      permissions: { deny: string[] };
    };
    expect(settings.sandbox).toMatchObject({
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
    });
    expect(settings.sandbox.network).toEqual({
      allowedDomains: ['registry.npmjs.org'],
      allowLocalBinding: true,
    });
    expect(settings.sandbox.filesystem).toEqual({
      denyRead: ['/Users/someone', '/tmp', `/private/tmp/claude-${uid}/-*`],
      allowRead: [
        '/tmp/run',
        '/Users/someone/.nvm/v26',
        '/tmp/run-npm-cache',
        '/tmp/run-tmp',
        `/private/tmp/claude-${uid}/-tmp-run`,
        '/Users/someone/.claude/projects/-tmp-run',
      ],
      allowWrite: [
        '/tmp/run',
        '/tmp/run-npm-cache',
        '/tmp/run-tmp',
        `/private/tmp/claude-${uid}/-tmp-run`,
      ],
    });
    expect(settings.permissions.deny).toEqual([
      'WebFetch',
      'WebSearch',
      'Read(//Users/someone/.ssh)',
      'Read(//Users/someone/.ssh/**)',
      'Read(//Users/someone/code)',
      'Read(//Users/someone/code/**)',
      'Read(//Users/someone/.claude/settings.json)',
      'Read(//Users/someone/.claude/settings.json/**)',
      'Read(//Users/someone/.claude/projects/-Users-someone-code)',
      'Read(//Users/someone/.claude/projects/-Users-someone-code/**)',
      'Edit(//Users/someone/**)',
    ]);
  });

  it('denies all of home when a folder on the way to the run’s own project can’t be listed', () => {
    expect(
      readDenies('/Users/someone', '/Users/someone/.claude/projects/-tmp-run', () => undefined),
    ).toEqual(['Read(//Users/someone/**)']);
  });
});

describe('summarize', () => {
  const line = (value: object) => JSON.stringify(value);
  const use = (id: string, name: string, input: object) =>
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
  const result = (id: string, text: string, isError = false) =>
    line({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: text }],
      },
    });

  it('counts tries, failed tries, corrections and the package files read', () => {
    const transcript = [
      line({ type: 'system', subtype: 'init' }),
      use('1', 'Read', { file_path: '/run/node_modules/@kylewillett/troupe/README.md' }),
      result('1', '# Troupe'),
      use('2', 'Bash', {
        command: 'grep -n spawn node_modules/@kylewillett/troupe/dist/index.d.ts',
      }),
      result('2', '18: spawn'),
      use('3', 'Write', { file_path: '/run/worker.ts' }),
      result('3', 'ok'),
      use('4', 'Bash', { command: 'npx vitest run' }),
      result('4', ' FAIL  worker.test.ts\n Tests  1 failed', true),
      use('5', 'Edit', { file_path: '/run/worker.ts' }),
      result('5', 'ok'),
      use('6', 'Edit', { file_path: '/run/worker.ts' }),
      result('6', 'ok'),
      use('7', 'Bash', { command: 'npx tsc --noEmit' }),
      result('7', ''),
      line({
        type: 'result',
        subtype: 'success',
        num_turns: 9,
        total_cost_usd: 0.42,
        duration_ms: 61_000,
      }),
    ].join('\n');
    expect(summarize(transcript)).toEqual({
      turns: 9,
      costUsd: 0.42,
      durationMs: 61_000,
      toolCalls: { Read: 1, Bash: 3, Write: 1, Edit: 2 },
      packageFilesRead: ['README.md', 'dist/index.d.ts'],
      tries: 2,
      failedTries: 1,
      corrections: 1,
      ending: 'success',
    });
  });

  it('adds up the turns of a run that resumed after a background task', () => {
    const parts = [
      line({
        type: 'result',
        subtype: 'success',
        num_turns: 16,
        total_cost_usd: 0.02,
        duration_ms: 90_000,
      }),
      line({
        type: 'result',
        subtype: 'success',
        num_turns: 1,
        total_cost_usd: 0.03,
        duration_ms: 95_000,
      }),
    ].join('\n');
    expect(summarize(parts)).toMatchObject({ turns: 17, costUsd: 0.03, durationMs: 95_000 });
  });

  it('says how a run that didn’t finish ended', () => {
    expect(summarize('').ending).toBe('no result');
    const capped = line({
      type: 'result',
      subtype: 'error_max_budget_usd',
      is_error: true,
      num_turns: 40,
    });
    expect(summarize(capped).ending).toBe('error_max_budget_usd');
  });
});
