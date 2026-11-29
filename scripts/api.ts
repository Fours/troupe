// The API report (decision 0046): one report per entry point in docs/api/, of the public
// declarations in dist/, as API Extractor prints them, plus what it leaves out: the declarations
// an entry point's API names that no entry point exports. A changed signature then changes a
// report, so it's a reviewed commit, never an accident.
//
// Usage, after `npm run build`:
//   node scripts/api.ts          rewrites docs/api/
//   node scripts/api.ts --check  fails, with a diff, if a report differs from the build
import {
  Extractor,
  ExtractorConfig,
  ExtractorLogLevel,
  type ExtractorMessage,
} from '@microsoft/api-extractor';
import console from 'node:console';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { ENTRY_POINTS, type EntryPoint, type Runtime } from './entry-points.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** Where the committed reports live. */
export const REPORT_FOLDER = join(ROOT, 'docs/api');

// API Extractor's checks that stay on are errors; these are the ones turned off, and why
// (0046). Forgotten exports are expected, a type from another entry point, and the section this
// script adds handles them. Release tags aren't used: everything an entry point exports is public.
const OFF = new Set(['ae-missing-release-tag', 'ae-forgotten-export']);

function compilerOptions(runtime: Runtime): Record<string, unknown> {
  return {
    target: 'es2023',
    module: 'nodenext',
    moduleResolution: 'nodenext',
    strict: true,
    lib: runtime === 'browser' ? ['es2023', 'dom'] : ['es2023'],
    types: runtime === 'node' ? ['node'] : [],
    typeRoots: [join(ROOT, 'node_modules/@types')],
  };
}

/** API Extractor's config for one entry point of the package built at `dist`. */
export function extractorConfig(entry: EntryPoint, dist: string, temp: string): ExtractorConfig {
  const types = join(dist, relative('dist', entry.types));
  return ExtractorConfig.prepare({
    configObject: {
      projectFolder: dist,
      mainEntryPointFilePath: types,
      newlineKind: 'lf',
      compiler: {
        overrideTsconfig: { compilerOptions: compilerOptions(entry.runtime), files: [types] },
      },
      apiReport: {
        enabled: true,
        reportFileName: entry.report,
        reportFolder: temp,
        reportTempFolder: temp,
      },
      docModel: { enabled: false },
      dtsRollup: { enabled: false },
      tsdocMetadata: { enabled: false },
      messages: {
        compilerMessageReporting: { default: { logLevel: ExtractorLogLevel.Error } },
        extractorMessageReporting: {
          default: { logLevel: ExtractorLogLevel.Error, addToApiReportFile: false },
          ...Object.fromEntries(
            [...OFF].map((id) => [
              id,
              { logLevel: ExtractorLogLevel.Warning, addToApiReportFile: false },
            ]),
          ),
        },
        // TSDoc's syntax checks would flag JSDoc's `@param opts.name` and the braces and `>` that
        // the comments' prose and examples use, and nothing renders them through its parser (0046).
        tsdocMessageReporting: { default: { logLevel: ExtractorLogLevel.None } },
      },
    },
    configObjectFullPath: undefined,
    packageJsonFullPath: join(ROOT, 'package.json'),
  });
}

/** A reference API Extractor couldn't place in the report: a name, where it was used. */
interface Forgotten {
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

/** One entry point's report as API Extractor writes it, and what it left out. */
function extract(
  entry: EntryPoint,
  dist: string,
): { report: string; forgotten: Forgotten[]; problems: string[] } {
  const temp = mkdtempSync(join(tmpdir(), 'troupe-api-'));
  try {
    const forgotten: Forgotten[] = [];
    const problems: string[] = [];
    const result = Extractor.invoke(extractorConfig(entry, dist, temp), {
      localBuild: true,
      messageCallback(message: ExtractorMessage) {
        message.handled = true;
        if (message.messageId === 'ae-forgotten-export') {
          const name = /The symbol "([^"]+)"/.exec(message.text)?.[1];
          if (name !== undefined && message.sourceFilePath !== undefined) {
            forgotten.push({
              name,
              file: message.sourceFilePath,
              line: message.sourceFileLine ?? 1,
              column: message.sourceFileColumn ?? 1,
            });
          }
          return;
        }
        if (
          message.logLevel !== ExtractorLogLevel.Error &&
          message.logLevel !== ExtractorLogLevel.Warning
        ) {
          return;
        }
        if (OFF.has(message.messageId)) return;
        if (message.messageId === 'console-api-report-created') return;
        const where =
          message.sourceFilePath === undefined
            ? ''
            : `${relative(dist, message.sourceFilePath)}:${String(message.sourceFileLine)}: `;
        problems.push(`${entry.specifier}: ${where}(${message.messageId}) ${message.text}`);
      },
    });
    if (!result.succeeded && problems.length === 0) {
      problems.push(`${entry.specifier}: API Extractor failed`);
    }
    const report = readFileSync(join(temp, entry.report), 'utf8');
    return { report, forgotten, problems };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** A program over every entry point's declarations, for finding what a name refers to. */
function declarations(dist: string, entries: readonly EntryPoint[]): ts.Program {
  const files = entries.map((entry) => join(dist, relative('dist', entry.types)));
  return ts.createProgram(files, {
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    lib: ['lib.es2023.d.ts', 'lib.dom.d.ts'],
    types: ['node'],
    typeRoots: [join(ROOT, 'node_modules/@types')],
    noEmit: true,
  });
}

function resolved(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** Each declared symbol an entry point exports, with the specifiers that export it. */
function exporters(
  prog: ts.Program,
  dist: string,
  entries: readonly EntryPoint[],
): Map<ts.Symbol, string[]> {
  const checker = prog.getTypeChecker();
  const result = new Map<ts.Symbol, string[]>();
  for (const entry of entries) {
    const source = prog.getSourceFile(join(dist, relative('dist', entry.types)));
    const module = source && checker.getSymbolAtLocation(source);
    if (module === undefined) throw new Error(`${entry.types} isn't a module`);
    for (const symbol of checker.getExportsOfModule(module)) {
      const target = resolved(checker, symbol);
      result.set(target, [...(result.get(target) ?? []), entry.specifier]);
    }
  }
  return result;
}

/**
 * The identifier named `name` that the message at `pos` is about: the first one at or after it,
 * since a message points at the start of the declaration that uses the name. In a declaration
 * file a top-level name means the same thing throughout, so any use of it would do.
 */
function identifierAt(source: ts.SourceFile, pos: number, name: string): ts.Identifier | undefined {
  const all: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name && isReference(node)) all.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return all.find((id) => id.getStart(source) >= pos) ?? all.at(-1);
}

/** Whether `id` names a type or a `typeof`'s value, rather than declaring something. */
function isReference(id: ts.Identifier): boolean {
  let node: ts.Node = id;
  while (ts.isQualifiedName(node.parent) && node.parent.left === node) node = node.parent;
  const parent = node.parent;
  return (
    (ts.isTypeReferenceNode(parent) && parent.typeName === node) ||
    (ts.isTypeQueryNode(parent) && parent.exprName === node) ||
    (ts.isExpressionWithTypeArguments(parent) && parent.expression === node)
  );
}

/** The names a declaration refers to, as types or `typeof`. */
function referencedIdentifiers(node: ts.Node): ts.Identifier[] {
  const result: ts.Identifier[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isTypeReferenceNode(n) || ts.isExpressionWithTypeArguments(n)) {
      const name = ts.isTypeReferenceNode(n) ? n.typeName : n.expression;
      const first = ts.isQualifiedName(name) ? leftmost(name) : name;
      if (ts.isIdentifier(first)) result.push(first);
    } else if (ts.isTypeQueryNode(n)) {
      const first = ts.isQualifiedName(n.exprName) ? leftmost(n.exprName) : n.exprName;
      if (ts.isIdentifier(first)) result.push(first);
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return result;
}

function leftmost(name: ts.QualifiedName): ts.EntityName {
  return ts.isQualifiedName(name.left) ? leftmost(name.left) : name.left;
}

const printer = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });

/** A declaration as source, without comments, and without `export` since it isn't one. */
function printed(declaration: ts.Declaration): string {
  const node = ts.isVariableDeclaration(declaration)
    ? declaration.parent.parent
    : (declaration as ts.Node);
  const text = printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile());
  return text.replace(/^export /, '');
}

/**
 * The section API Extractor's report lacks: every declaration that `forgotten` leads to, those
 * no entry point exports in full, and for the rest, which entry point exports them. Unexported
 * declarations are followed, since they can name more of the same.
 */
function notExported(
  prog: ts.Program,
  owners: Map<ts.Symbol, string[]>,
  forgotten: readonly Forgotten[],
): string {
  const checker = prog.getTypeChecker();
  const elsewhere = new Map<string, string>();
  const unexported = new Map<ts.Symbol, { name: string; text: string }>();
  const queue: { symbol: ts.Symbol; name: string }[] = [];
  for (const f of forgotten) {
    const source = prog.getSourceFile(f.file);
    if (source === undefined) throw new Error(`${f.file} isn't in the program`);
    const pos = source.getPositionOfLineAndCharacter(f.line - 1, f.column - 1);
    const id = identifierAt(source, pos, f.name);
    const symbol = id && checker.getSymbolAtLocation(id);
    if (symbol === undefined)
      throw new Error(`can't find ${f.name} at ${f.file}:${String(f.line)}`);
    queue.push({ symbol: resolved(checker, symbol), name: f.name });
  }
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const { symbol, name } = next;
    // A declaration's own type parameters: part of what's printed, not something it names.
    if (symbol.flags & ts.SymbolFlags.TypeParameter) continue;
    const specifiers = owners.get(symbol);
    if (specifiers !== undefined) {
      elsewhere.set(name, specifiers.join(', '));
      continue;
    }
    if (unexported.has(symbol)) continue;
    const declarations = (symbol.declarations ?? []).filter((d) =>
      d.getSourceFile().fileName.includes('/dist/'),
    );
    // Something from TypeScript's own libraries, such as Promise: not this package's to report.
    if (declarations.length === 0) continue;
    unexported.set(symbol, { name, text: declarations.map(printed).join('\n') });
    for (const declaration of declarations) {
      for (const id of referencedIdentifiers(declaration)) {
        const referenced = checker.getSymbolAtLocation(id);
        if (referenced !== undefined) {
          queue.push({ symbol: resolved(checker, referenced), name: id.text });
        }
      }
    }
  }
  if (elsewhere.size === 0 && unexported.size === 0) return '';
  const lines = [
    '## Not exported',
    '',
    "Declarations this entry point's API names that it doesn't export itself.",
    '',
    '```ts',
  ];
  for (const [name, specifiers] of [...elsewhere].sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`// ${name}: exported by ${specifiers}`);
  }
  const bodies = [...unexported.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => d.text);
  if (elsewhere.size > 0 && bodies.length > 0) lines.push('');
  if (bodies.length > 0) lines.push(bodies.join('\n\n'));
  lines.push('```', '');
  return lines.join('\n');
}

/** Each entry point's report, by file name, for the package built at `dist`, and any problems. */
export function buildReports(
  dist: string,
  entries: readonly EntryPoint[] = ENTRY_POINTS,
): { reports: Map<string, string>; problems: string[] } {
  // A part of the package, as the tests build, can only point at the entry points it has.
  const prog = declarations(dist, entries);
  const owners = exporters(prog, dist, entries);
  const reports = new Map<string, string>();
  const problems: string[] = [];
  for (const entry of entries) {
    const extracted = extract(entry, dist);
    problems.push(...extracted.problems);
    // API Extractor names the package, which is the same for all twelve.
    const report = extracted.report.replace(
      /^## API Report File for ".*"$/m,
      `## API Report File for "${entry.specifier}"`,
    );
    const section = notExported(prog, owners, extracted.forgotten);
    reports.set(entry.report, section === '' ? report : `${report}\n${section}`);
  }
  return { reports, problems };
}

/** The lines that differ between two texts, as a short unified-style listing. */
export function lineDiff(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  // A longest common subsequence over lines: reports are a few hundred lines at most.
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const row = lcs[i] as number[];
      row[j] =
        a[i] === b[j]
          ? ((lcs[i + 1] as number[])[j + 1] as number) + 1
          : Math.max((lcs[i + 1] as number[])[j] as number, row[j + 1] as number);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (
      i < a.length &&
      (j === b.length ||
        ((lcs[i + 1] as number[])[j] as number) >= ((lcs[i] as number[])[j + 1] as number))
    ) {
      // Removals before additions, as a unified diff lists them.
      out.push(`- ${String(a[i])}`);
      i++;
    } else {
      out.push(`+ ${String(b[j])}`);
      j++;
    }
  }
  return out;
}

/** What differs between the reports in `folder` and the package built at `dist`. */
export function checkReports(
  dist: string,
  folder = REPORT_FOLDER,
  entries = ENTRY_POINTS,
): string[] {
  const { reports, problems } = buildReports(dist, entries);
  for (const [file, report] of reports) {
    let committed: string;
    try {
      committed = readFileSync(join(folder, file), 'utf8');
    } catch {
      problems.push(`docs/api/${file} is missing: run npm run api`);
      continue;
    }
    if (committed !== report) {
      problems.push(`docs/api/${file} differs from the build:`, ...lineDiff(committed, report));
    }
  }
  return problems;
}

function main(args: readonly string[]): void {
  const dist = join(ROOT, 'dist');
  if (args.includes('--check')) {
    const problems = checkReports(dist);
    if (problems.length > 0) {
      for (const problem of problems) console.error(`api: ${problem}`);
      console.error('api: if the API is meant to change, run npm run api and commit the reports');
      process.exit(1);
    }
    console.log(`api: ${String(ENTRY_POINTS.length)} reports match the build`);
    return;
  }
  const { reports, problems } = buildReports(dist);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`api: ${problem}`);
    process.exit(1);
  }
  mkdirSync(REPORT_FOLDER, { recursive: true });
  for (const [file, report] of reports) writeFileSync(join(REPORT_FOLDER, file), report);
  console.log(`api: wrote ${String(reports.size)} reports to docs/api/`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
