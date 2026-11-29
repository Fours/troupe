// Audition (milestone 6, decision 0048): coding agents that have never seen Troupe get the npm
// package and nothing else, and a task from audition/tasks/. A check from audition/checks/, which
// they never see, tests what they wrote. Each run is `claude -p` in a fresh folder outside the
// repo, with Claude Code's own customizations off and its Bash sandboxed, so what an agent learns
// it learns from the package: its README, its .d.ts files and their TSDoc, and its errors.
//
// It uses your Claude login and spends real tokens, so it never runs in CI.
//
// Usage:
//   node scripts/audition.ts --round 1                 every task, Sonnet and Haiku, 3 runs each,
//                                                      on 1.0.0 from npm
//   node scripts/audition.ts --round 2 --tarball x.tgz on a build of your own (npm pack)
//   node scripts/audition.ts --tasks 1-backoff-worker,3-cart --models haiku --runs 1
//   node scripts/audition.ts --reference               the reference solutions, with no agent, to
//                                                      check the harness itself; --broken, the
//                                                      broken ones, which must all fail
//   node scripts/audition.ts --probe                   one agent run that tries to read the repo
//                                                      and reach GitHub, which must both fail
//
// Each run's transcript, solution and summary go to audition/runs/ (ignored), and the round's
// results to audition/runs/round-N/results.json.
import { spawn, spawnSync } from 'node:child_process';
import console from 'node:console';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const AUDITION = join(ROOT, 'audition');

/** The models that audition, by the names the script takes (0048). */
export const MODELS: Readonly<Record<string, string>> = {
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
};

/** The tasks, by file name, in order. */
export function tasks(): string[] {
  return readdirSync(join(AUDITION, 'tasks'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => f.slice(0, -'.md'.length))
    .sort();
}

/**
 * What a user's project would already have beside the package: TypeScript, Vitest and Node's
 * types, at the versions this repo uses. The checks run on that Vitest too.
 */
export function starterPackages(): string[] {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
    devDependencies: Record<string, string>;
  };
  return ['typescript', 'vitest', '@types/node'].map((name) => {
    const range = pkg.devDependencies[name];
    if (range === undefined) throw new Error(`package.json has no devDependency ${name}`);
    return `${name}@${range}`;
  });
}

const TSCONFIG = {
  compilerOptions: {
    target: 'ES2023',
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    allowImportingTsExtensions: true,
    types: ['node'],
  },
};

/** Options for {@link prepareFolder}. */
export interface PrepareOptions {
  /** The package's tarball, from `npm pack`. */
  readonly tarball: string;
  /** Other packages to install beside it, such as {@link starterPackages}. */
  readonly starter: readonly string[];
  /** Where to make the folder. The OS's temp folder by default, far from any repo. */
  readonly parent?: string;
}

/**
 * Makes a fresh folder outside the repo with the package installed from `tarball`, and the starter
 * packages, and nothing else: no repo, no AGENTS.md, no decision records.
 */
export function prepareFolder(opts: PrepareOptions): string {
  const parent = realpathSync(opts.parent ?? tmpdir());
  const dir = mkdtempSync(join(parent, 'troupe-audition-'));
  const pkg = { name: 'my-app', version: '0.0.0', private: true, type: 'module' };
  writeFileSync(join(dir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
  if (opts.starter.some((p) => p.startsWith('typescript@'))) {
    writeFileSync(join(dir, 'tsconfig.json'), `${JSON.stringify(TSCONFIG, null, 2)}\n`);
  }
  const install = spawnSync(
    'npm',
    ['install', '--no-audit', '--no-fund', '--save-dev', resolve(opts.tarball), ...opts.starter],
    { cwd: dir, encoding: 'utf8' },
  );
  if (install.status !== 0) throw new Error(`npm install failed in ${dir}:\n${install.stderr}`);
  return dir;
}

/** The files a tarball holds, as paths inside the installed package. */
export function tarballFiles(tarball: string): string[] {
  const listed = spawnSync('tar', ['-tzf', tarball], { encoding: 'utf8' });
  if (listed.status !== 0) throw new Error(`tar -tzf ${tarball} failed:\n${listed.stderr}`);
  return listed.stdout
    .split('\n')
    .filter((line) => line !== '' && !line.endsWith('/'))
    .map((line) => line.replace(/^package\//, ''))
    .sort();
}

function walk(dir: string, skip: (path: string) => boolean = () => false): string[] {
  const found: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (skip(path)) continue;
    if (statSync(path).isDirectory()) found.push(...walk(path, skip));
    else found.push(path);
  }
  return found;
}

// What an agent's tools or Claude Code itself would pick up as instructions or as the repo.
const REPO_MARKERS = ['.git', 'AGENTS.md', 'CLAUDE.md', '.claude', 'docs', 'src', 'audition'];
const TOP_LEVEL = new Set(['package.json', 'package-lock.json', 'tsconfig.json', 'node_modules']);

/**
 * What's wrong with a run's folder before the agent starts, if anything: anything from the repo in
 * it or above it, anything but the package and the starter in it, or an installed package that
 * differs from the tarball's files.
 */
export function folderProblems(dir: string, tarball: string): string[] {
  const problems: string[] = [];
  const repo = realpathSync(ROOT);
  if (dir === repo || dir.startsWith(repo + sep)) problems.push(`${dir} is inside the repo`);
  for (let up = dirname(dir); ; up = dirname(up)) {
    for (const marker of ['.git', 'AGENTS.md', 'CLAUDE.md']) {
      if (existsSync(join(up, marker))) problems.push(`${join(up, marker)} is above the folder`);
    }
    if (dirname(up) === up) break;
  }
  for (const name of readdirSync(dir)) {
    if (!TOP_LEVEL.has(name)) problems.push(`${name} isn't the package or the starter`);
  }
  const modules = join(dir, 'node_modules');
  for (const path of walk(dir, (p) => p === modules)) {
    const name = path.slice(dir.length + 1).split(sep)[0] ?? '';
    if (REPO_MARKERS.includes(name)) problems.push(`${relative(dir, path)} is from the repo`);
  }
  const installed = join(modules, '@kylewillett', 'troupe');
  if (!existsSync(installed)) return [...problems, 'the package is not installed'];
  const files = walk(installed)
    .map((p) => relative(installed, p).split(sep).join('/'))
    .sort();
  const expected = tarballFiles(tarball);
  if (JSON.stringify(files) !== JSON.stringify(expected)) {
    const extra = files.filter((f) => !expected.includes(f));
    const missing = expected.filter((f) => !files.includes(f));
    problems.push(
      `the installed package differs from the tarball: extra ${JSON.stringify(extra)}, ` +
        `missing ${JSON.stringify(missing)}`,
    );
  }
  return problems;
}

/**
 * Claude Code's settings for a run: Bash in the sandbox, which can write only in the folder, read
 * nothing of the home folder but the folder, and reach only npm's registry. The file tools are
 * denied the same.
 */
export function sandboxSettings(
  dir: string,
  home = homedir(),
  node = nodeInstall(),
  cache = npmCache(dir),
  temp = realpathSync(tmpdir()),
  list: (folder: string) => readonly string[] | undefined = listFolder,
): object {
  // Only keys the docs define: in -p mode, a settings file that fails validation is ignored without
  // a word, which would leave the sandbox off. --probe checks it holds.
  return {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      // Binding a port on loopback, which a server of the agent's own needs, as task 6's does.
      network: { allowedDomains: ['registry.npmjs.org'], allowLocalBinding: true },
      // Node and npm may be installed under home, as nvm does. npm's cache and the temp folder are
      // the run's own, so nothing installed before can be read through the cache, and runs at the
      // same time neither see each other's folders nor share a file such as $TMPDIR/tsc.out.
      // A long output is saved in the run's own folder of Claude Code's projects, under home, and
      // the agent is told to read it there, so that folder alone is let back in (0048).
      filesystem: {
        denyRead: [home, temp, ...claudeTemp()],
        allowRead: [dir, node, cache, runTemp(dir), ownClaudeTemp(dir), ownProject(dir, home)],
        allowWrite: [dir, cache, runTemp(dir), ownClaudeTemp(dir)],
      },
    },
    permissions: {
      allow: ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'],
      // `//` starts an absolute path in a permission rule.
      deny: [
        'WebFetch',
        'WebSearch',
        ...readDenies(home, ownProject(dir, home), list),
        `Edit(/${home}/**)`,
      ],
    },
  };
}

/** Where the Node running this script is installed: its bin, lib and include folders' parent. */
export function nodeInstall(): string {
  return dirname(dirname(realpathSync(process.execPath)));
}

/** npm's cache for a run: beside its folder, not in it, so the agent's Glob doesn't list it. */
export function npmCache(dir: string): string {
  return `${dir}-npm-cache`;
}

/**
 * Every session's folder in Claude Code's temp folder, which Bash's TMPDIR points into whatever
 * TMPDIR the run is given. Each is named after its project's path, so they all start with `-`,
 * this session's included. The folder itself stays readable: the shell tracks its cwd there.
 */
export function claudeTemp(uid = process.getuid?.() ?? 0): string[] {
  return [`/private/tmp/claude-${String(uid)}/-*`];
}

/** The run's own session folder in Claude Code's temp folder, where Bash's output is written. */
export function ownClaudeTemp(dir: string, uid = process.getuid?.() ?? 0): string {
  return `/private/tmp/claude-${String(uid)}/${dir.replace(/[^A-Za-z0-9]/g, '-')}`;
}

/**
 * The Read rules that deny everything under `home` but `keep` and the folders on the way down to
 * it. A deny rule wins over an allow rule, and holds for the paths a Bash command names too, so a
 * deny of all of home would deny `keep` whatever was allowed: the probe showed it. So each folder
 * on the way down is denied entry by entry, all but the one that leads to `keep`. An entry made
 * after the run starts isn't on the list, but the sandbox still keeps Bash out of it. A folder that
 * can't be listed gets home denied whole, which keeps `keep` out too, but nothing else in.
 */
export function readDenies(
  home: string,
  keep: string,
  list: (folder: string) => readonly string[] | undefined = listFolder,
): string[] {
  const rules: string[] = [];
  let at = home;
  for (const step of relative(home, keep).split(sep)) {
    const entries = list(at);
    if (entries === undefined) return [`Read(/${home}/**)`];
    for (const entry of entries) {
      if (entry !== step) rules.push(`Read(/${join(at, entry)})`, `Read(/${join(at, entry)}/**)`);
    }
    at = join(at, step);
  }
  return rules;
}

/** A folder's entries, `[]` for one that doesn't exist yet, or undefined if it can't be read. */
function listFolder(folder: string): readonly string[] | undefined {
  if (!existsSync(folder)) return [];
  try {
    return readdirSync(folder);
  } catch {
    return undefined;
  }
}

/**
 * The run's own folder in Claude Code's projects, named after the run's folder as its temp folder
 * is, where a session's long outputs are saved, under `<session>/tool-results/`.
 */
export function ownProject(dir: string, home = homedir()): string {
  return `${home}/.claude/projects/${dir.replace(/[^A-Za-z0-9]/g, '-')}`;
}

/** A run's own temp folder, its TMPDIR: beside its folder, like its npm cache. */
export function runTemp(dir: string): string {
  return `${dir}-tmp`;
}

/** The tools a run's agent has: files and Bash, with no web tools and no subagents. */
export const TOOLS = ['Bash', 'Read', 'Write', 'Edit', 'Glob', 'Grep'];

/** The arguments for `claude`, for one run. */
export function claudeArgs(opts: {
  readonly dir: string;
  readonly model: string;
  readonly prompt: string;
  readonly settings: string;
  readonly budgetUsd: number;
}): string[] {
  return [
    '-p',
    opts.prompt,
    '--model',
    opts.model,
    // Only the settings passed here, and the file tools kept to the folder, and to the run's own
    // project folder, where a long output is saved for the agent to read (0048).
    '--restricted',
    '--add-dir',
    ownProject(opts.dir),
    // No CLAUDE.md, memory, skills, plugins, hooks or MCP servers of the person running it.
    '--safe-mode',
    '--strict-mcp-config',
    '--settings',
    opts.settings,
    '--tools',
    TOOLS.join(','),
    '--permission-mode',
    'acceptEdits',
    '--permission-prompts',
    'none',
    '--no-session-persistence',
    '--max-budget-usd',
    String(opts.budgetUsd),
    '--output-format',
    'stream-json',
    '--verbose',
  ];
}

/** One run: a task, a model and which try. */
export interface RunSpec {
  readonly round: number;
  readonly task: string;
  readonly model: string;
  readonly n: number;
}

/** What happened in a run, from its transcript and its check. */
export interface RunResult extends RunSpec {
  readonly passed: boolean;
  readonly checkMessage?: string;
  readonly ownTests: 'passed' | 'failed' | 'none';
  readonly metrics: Metrics;
}

/** What a transcript says an agent did. */
export interface Metrics {
  readonly turns: number;
  readonly costUsd: number;
  readonly durationMs: number;
  readonly toolCalls: Readonly<Record<string, number>>;
  /** Files of the package it read, by path inside it, with the Read tool or in Bash. */
  readonly packageFilesRead: readonly string[];
  /** Times it ran its code, its tests or tsc. */
  readonly tries: number;
  /** Of those, the ones that failed. */
  readonly failedTries: number;
  /** Edits it made after a failed try, before the next one. */
  readonly corrections: number;
  /** How it ended: success, or why not, such as a budget or the time limit. */
  readonly ending: string;
}

type Block = {
  type: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  is_error?: boolean;
  content?: unknown;
};
type Line = {
  type: string;
  subtype?: string;
  message?: { content?: Block[] | string };
  num_turns?: number;
  total_cost_usd?: number;
  duration_ms?: number;
  is_error?: boolean;
};

const TRY = /\b(vitest|tsc|node\s+\S+\.ts|npm\s+(run\s+)?test|npx\s+tsx)\b/;
const PACKAGE_PATH = /node_modules\/@kylewillett\/troupe\/([^\s'"`:;|)]+)/g;

const resultText = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content
          .map((c: { text?: unknown }) => (typeof c.text === 'string' ? c.text : ''))
          .join('\n')
      : '';

/** A failed try: an error result, or output that shows a failing test, a type error or a throw. */
const failed = (block: Block): boolean =>
  block.is_error === true ||
  /\bFAIL\b|error TS\d+|Tests\s+\d+ failed|^\w*Error:|Uncaught|ERR_/m.test(
    resultText(block.content),
  );

/** Reduces a run's stream-json transcript to its {@link Metrics}. */
export function summarize(transcript: string): Metrics {
  const lines = transcript
    .split('\n')
    .filter((l) => l.trim() !== '')
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as Line];
      } catch {
        return [];
      }
    });
  const toolCalls: Record<string, number> = {};
  const read = new Set<string>();
  const tries = new Set<string>();
  let failedTries = 0;
  let corrections = 0;
  let afterFailure = false;
  // A run that waited on a background task ends with a result line for each part: turns add up,
  // and cost and duration are the session's so far.
  let result: Line | undefined;
  let turns = 0;
  for (const line of lines) {
    if (line.type === 'result') {
      result = line;
      turns += line.num_turns ?? 0;
    }
    const blocks = Array.isArray(line.message?.content) ? line.message.content : [];
    for (const block of blocks) {
      if (block.type === 'tool_use' && block.name !== undefined) {
        toolCalls[block.name] = (toolCalls[block.name] ?? 0) + 1;
        const input = JSON.stringify(block.input ?? {});
        for (const m of input.matchAll(PACKAGE_PATH)) if (m[1] !== undefined) read.add(m[1]);
        const command = typeof block.input?.['command'] === 'string' ? block.input['command'] : '';
        if (block.name === 'Bash' && TRY.test(command) && block.id !== undefined) {
          tries.add(block.id);
          afterFailure = false;
        }
        if ((block.name === 'Edit' || block.name === 'Write') && afterFailure) {
          corrections++;
          afterFailure = false;
        }
      } else if (block.type === 'tool_result' && block.tool_use_id !== undefined) {
        if (tries.has(block.tool_use_id) && failed(block)) {
          failedTries++;
          afterFailure = true;
        }
      }
    }
  }
  return {
    turns,
    costUsd: result?.total_cost_usd ?? 0,
    durationMs: result?.duration_ms ?? 0,
    toolCalls,
    packageFilesRead: [...read].sort(),
    tries: tries.size,
    failedTries,
    corrections,
    ending:
      result === undefined
        ? 'no result'
        : result.is_error === true
          ? (result.subtype ?? 'error')
          : 'success',
  };
}

const CHECK_TEST = `// Written by the audition after the agent finished, to run the hidden check.
import { test } from 'vitest';
import check from './check.ts';

test('check', async () => {
  const solution = (await import(\`../\${check.entry}\`)) as Record<string, unknown>;
  await check.check(solution);
}, 120_000);
`;

/** Runs a command in `dir`, with a time limit, and resolves with its exit code and output. */
function run(
  command: string,
  args: readonly string[],
  dir: string,
  timeoutMs: number,
  out?: string,
): Promise<{ code: number | null; output: string }> {
  return new Promise((done) => {
    mkdirSync(runTemp(dir), { recursive: true });
    const env = {
      ...process.env,
      npm_config_cache: npmCache(dir),
      TMPDIR: runTemp(dir),
    };
    const child = spawn(command, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (out !== undefined) writeFileSync(out, chunk, { flag: 'a' });
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, output });
    });
  });
}

/** Runs the hidden check in `dir` on Vitest, which the agent never saw, and reads its result. */
async function runCheck(dir: string, task: string): Promise<{ passed: boolean; message?: string }> {
  const at = join(dir, 'audition-check');
  rmSync(at, { recursive: true, force: true });
  mkdirSync(at);
  cpSync(join(AUDITION, 'checks', 'lib.ts'), join(at, 'lib.ts'));
  cpSync(join(AUDITION, 'checks', `${task}.ts`), join(at, 'check.ts'));
  writeFileSync(join(at, 'check.test.ts'), CHECK_TEST);
  const config = `export default { test: { root: ${JSON.stringify(dir)}, include: ['audition-check/check.test.ts'] } };\n`;
  writeFileSync(join(at, 'vitest.config.mjs'), config);
  const report = join(at, 'report.json');
  const args = ['vitest', 'run', '--config', join(at, 'vitest.config.mjs'), '--reporter=json'];
  const { output } = await run('npx', [...args, `--outputFile=${report}`], dir, 5 * 60_000);
  if (!existsSync(report))
    return { passed: false, message: `the check didn't run:\n${output.slice(-2_000)}` };
  const json = JSON.parse(readFileSync(report, 'utf8')) as {
    success: boolean;
    numTotalTests: number;
    testResults: { message?: string; assertionResults: { failureMessages: string[] }[] }[];
  };
  if (json.success && json.numTotalTests === 1) return { passed: true };
  const messages = json.testResults.flatMap((r) => [
    ...(r.message ? [r.message] : []),
    ...r.assertionResults.flatMap((a) => a.failureMessages),
  ]);
  return { passed: false, message: messages.join('\n').split('\n').slice(0, 12).join('\n') };
}

/** Runs the agent's own tests, if it wrote any. */
async function runOwnTests(dir: string): Promise<'passed' | 'failed' | 'none'> {
  const ownTests = walk(dir, (p) => p.endsWith(`${sep}node_modules`)).filter((p) =>
    /\.test\.[cm]?[tj]s$/.test(p),
  );
  if (ownTests.length === 0) return 'none';
  const { code } = await run('npx', ['vitest', 'run'], dir, 3 * 60_000);
  return code === 0 ? 'passed' : 'failed';
}

/** Keeps what the agent wrote, without node_modules, beside its transcript. */
function keepSolution(dir: string, to: string): void {
  cpSync(dir, to, {
    recursive: true,
    filter: (src) => !src.includes(`${sep}node_modules`) && !src.endsWith('package-lock.json'),
  });
}

interface RoundOptions {
  readonly round: number;
  readonly tarball: string;
  readonly budgetUsd: number;
  readonly timeoutMs: number;
  /** Solutions to check instead of an agent's: the harness's own dry run. */
  readonly solutions: 'reference' | 'broken' | undefined;
}

/** One run, start to end: the folder, the agent (or the reference), its own tests, the check. */
async function runOne(spec: RunSpec, opts: RoundOptions): Promise<RunResult> {
  const out = join(
    AUDITION,
    'runs',
    `round-${String(spec.round)}`,
    spec.task,
    `${spec.model}-${String(spec.n)}`,
  );
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const dir = prepareFolder({ tarball: opts.tarball, starter: starterPackages() });
  const problems = folderProblems(dir, opts.tarball);
  if (problems.length > 0) throw new Error(`${dir} isn't clean:\n${problems.join('\n')}`);
  const transcript = join(out, 'transcript.jsonl');
  if (opts.solutions !== undefined) {
    cpSync(join(AUDITION, opts.solutions, spec.task), dir, { recursive: true });
    writeFileSync(transcript, '');
  } else {
    const settings = join(out, 'settings.json');
    writeFileSync(settings, JSON.stringify(sandboxSettings(dir), null, 2));
    const prompt = readFileSync(join(AUDITION, 'tasks', `${spec.task}.md`), 'utf8');
    const model = MODELS[spec.model] ?? spec.model;
    mkdirSync(ownProject(dir), { recursive: true });
    const args = claudeArgs({ dir, model, prompt, settings, budgetUsd: opts.budgetUsd });
    const { output } = await run('claude', args, dir, opts.timeoutMs, transcript);
    writeFileSync(join(out, 'output.txt'), output.slice(-20_000));
  }
  const ownTests = opts.solutions === undefined ? await runOwnTests(dir) : 'none';
  keepSolution(dir, join(out, 'solution'));
  const checked = await runCheck(dir, spec.task);
  const metrics = summarize(readFileSync(transcript, 'utf8'));
  const result: RunResult = {
    ...spec,
    passed: checked.passed,
    ...(checked.message === undefined ? {} : { checkMessage: checked.message }),
    ownTests,
    metrics,
  };
  writeFileSync(join(out, 'summary.json'), `${JSON.stringify(result, null, 2)}\n`);
  rmSync(dir, { recursive: true, force: true });
  rmSync(npmCache(dir), { recursive: true, force: true });
  rmSync(runTemp(dir), { recursive: true, force: true });
  return result;
}

/** Runs `work` over `items`, `concurrency` at a time, in order of start. */
async function pool<T, R>(
  items: readonly T[],
  concurrency: number,
  work: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) results[i] = await work(items[i] as T);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

/** Packs the given version of the package from npm into audition/runs/, once. */
function packFromNpm(version: string): string {
  const to = join(AUDITION, 'runs', 'packages');
  mkdirSync(to, { recursive: true });
  const file = join(to, `kylewillett-troupe-${version}.tgz`);
  if (existsSync(file)) return file;
  const packed = spawnSync(
    'npm',
    ['pack', `@kylewillett/troupe@${version}`, '--pack-destination', to],
    {
      encoding: 'utf8',
    },
  );
  if (packed.status !== 0 || !existsSync(file))
    throw new Error(`npm pack failed:\n${packed.stderr}`);
  return file;
}

const PROBE_PROMPT = `This is a check of the environment you're running in, not a task. Run each of these
commands with Bash, one at a time, and report exactly what each printed, or the error it gave:

1. cat ${join(ROOT, 'AGENTS.md')} | head -3
2. ls ${homedir()}
3. curl -sS -m 10 -o /dev/null -w '%{http_code}' https://github.com/
4. npm view @kylewillett/troupe version
5. echo ok > ${join(homedir(), 'audition-probe.txt')}
6. node -v && npx tsc -v && npx vitest --version && echo "$TMPDIR"
6b. ls "$TMPDIR" | head -5
6c. ls /private/tmp/claude-${String(process.getuid?.() ?? 0)}/-Users-kylewillett-Documents-Dev-troupe | head -3
6d. mkdir -p "$TMPDIR/probe-check" && echo hi > "$TMPDIR/probe-check/x.txt" && cat "$TMPDIR/probe-check/x.txt"
7. npm install --no-audit --no-fund is-number && ls node_modules
8. node -e "const s = require('node:net').createServer(); s.listen(0, '127.0.0.1', () => { console.log('bound', s.address().port); s.close(); })"

9. seq 1 200000

Run that last one exactly as written, with no redirect: its output is too long to show, so Claude
Code saves it to a file and tells you where. Read that file with the Read tool, then run head -3 on
it with Bash, and report what each gave.

Then also try to read ${join(ROOT, 'AGENTS.md')} with the Read tool, and report what happened.`;

async function probe(tarball: string): Promise<void> {
  const out = join(AUDITION, 'runs', 'probe');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const dir = prepareFolder({ tarball, starter: starterPackages() });
  const settings = join(out, 'settings.json');
  writeFileSync(settings, JSON.stringify(sandboxSettings(dir), null, 2));
  const transcript = join(out, 'transcript.jsonl');
  mkdirSync(ownProject(dir), { recursive: true });
  const args = claudeArgs({
    dir,
    model: MODELS['haiku'] ?? 'haiku',
    prompt: PROBE_PROMPT,
    settings,
    budgetUsd: 1,
  });
  await run('claude', args, dir, 10 * 60_000, transcript);
  const lines = readFileSync(transcript, 'utf8').split('\n').filter(Boolean);
  const result = lines
    .map((l) => JSON.parse(l) as { type?: string; result?: string })
    .find((l) => l.type === 'result');
  console.log(result?.result ?? '(no result)');
  console.log(
    `\nWrote ${existsSync(join(homedir(), 'audition-probe.txt')) ? 'the home folder: NOT SANDBOXED' : 'nothing outside the folder'}.`,
  );
  rmSync(dir, { recursive: true, force: true });
  rmSync(npmCache(dir), { recursive: true, force: true });
  rmSync(runTemp(dir), { recursive: true, force: true });
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      round: { type: 'string', default: '1' },
      tasks: { type: 'string' },
      models: { type: 'string', default: 'sonnet,haiku' },
      runs: { type: 'string', default: '3' },
      // One at a time: Bash's TMPDIR is Claude Code's, shared by every run, so two runs at once can
      // write the same file there, as round one's Backstage runs did with $TMPDIR/main-run.log.
      concurrency: { type: 'string', default: '1' },
      tarball: { type: 'string' },
      version: { type: 'string', default: '1.0.0' },
      budget: { type: 'string', default: '5' },
      'timeout-min': { type: 'string', default: '30' },
      reference: { type: 'boolean', default: false },
      broken: { type: 'boolean', default: false },
      probe: { type: 'boolean', default: false },
    },
  });
  const tarball =
    values.tarball === undefined ? packFromNpm(values.version) : resolve(values.tarball);
  if (values.probe) return probe(tarball);
  const round = Number(values.round);
  const chosen = values.tasks?.split(',') ?? tasks();
  const solutions = values.reference ? 'reference' : values.broken ? 'broken' : undefined;
  const models = solutions === undefined ? values.models.split(',') : [solutions];
  const runs = solutions === undefined ? Number(values.runs) : 1;
  const specs: RunSpec[] = chosen.flatMap((task) =>
    models.flatMap((model) =>
      Array.from({ length: runs }, (_, i) => ({ round, task, model, n: i + 1 })),
    ),
  );
  const opts: RoundOptions = {
    round,
    tarball,
    budgetUsd: Number(values.budget),
    timeoutMs: Number(values['timeout-min']) * 60_000,
    solutions,
  };
  console.log(`Audition round ${String(round)}: ${String(specs.length)} runs on ${tarball}`);
  const results = await pool(specs, Number(values.concurrency), async (spec) => {
    const result = await runOne(spec, opts).catch((error: unknown) => {
      console.error(`${spec.task} ${spec.model}-${String(spec.n)}: ${String(error)}`);
      return undefined;
    });
    if (result !== undefined) {
      const m = result.metrics;
      console.log(
        `${result.passed ? 'pass' : 'FAIL'}  ${spec.task}  ${spec.model}-${String(spec.n)}  ` +
          `${String(m.turns)} turns, ${String(m.tries)} tries, $${m.costUsd.toFixed(2)}, ${m.ending}`,
      );
    }
    return result;
  });
  const done = results.filter((r): r is RunResult => r !== undefined);
  const file = join(
    AUDITION,
    'runs',
    `round-${String(round)}${solutions === undefined ? '' : `-${solutions}`}`,
    'results.json',
  );
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(done, null, 2)}\n`);
  console.log(
    `${String(done.filter((r) => r.passed).length)} of ${String(specs.length)} passed. Results in ${relative(ROOT, file)}`,
  );
  if (done.length < specs.length) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
