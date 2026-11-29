// The package's twelve entry points, once: what each is called, where its declarations are built
// and written from, where its API report goes (decision 0046), and what it runs on, which says what
// its declarations may name. test/package.test.ts, test/tsdoc.test.ts and scripts/api.ts all read
// this list, and test/api.test.ts checks it against package.json's exports.

/** What an entry point's declarations may name besides ES2023's own. */
export type Runtime = 'any' | 'node' | 'browser';

/** One entry point of the package. */
export interface EntryPoint {
  /** The specifier a user imports, such as `@kylewillett/troupe/persistence`. */
  readonly specifier: string;
  /** Its key in package.json's `exports`. */
  readonly subpath: string;
  /** Its declarations, relative to the repository root, as package.json's `types` names them. */
  readonly types: string;
  /** The file its declarations are built from, relative to the repository root. */
  readonly source: string;
  /** Its API report's file name in docs/api/. */
  readonly report: string;
  /** Node types for src/node/, the DOM for the embeddable UI, and nothing else for the rest. */
  readonly runtime: Runtime;
}

const PACKAGE = '@kylewillett/troupe';

function entry(subpath: string, types: string, source: string, runtime: Runtime): EntryPoint {
  const name = subpath === '.' ? 'troupe' : subpath.slice(2).replaceAll('/', '-');
  return {
    specifier: subpath === '.' ? PACKAGE : `${PACKAGE}/${subpath.slice(2)}`,
    subpath,
    types,
    source,
    report: `${name}.api.md`,
    runtime,
  };
}

/** Every entry point, in package.json's order. */
export const ENTRY_POINTS: readonly EntryPoint[] = [
  entry('.', 'dist/index.d.ts', 'src/index.ts', 'any'),
  entry('./testkit', 'dist/testkit/index.d.ts', 'src/testkit/index.ts', 'any'),
  entry('./persistence', 'dist/persistence/index.d.ts', 'src/persistence/index.ts', 'any'),
  entry('./persistence/sqlite', 'dist/node/sqlite/index.d.ts', 'src/node/sqlite/index.ts', 'node'),
  entry(
    './persistence/postgres',
    'dist/persistence/postgres/index.d.ts',
    'src/persistence/postgres/index.ts',
    'any',
  ),
  entry('./backstage', 'dist/backstage/index.d.ts', 'src/backstage/index.ts', 'any'),
  // The build ships ui-api.ts's declarations as its index.d.ts (decision 0045).
  entry('./backstage/ui', 'dist/backstage/ui/index.d.ts', 'backstage/src/ui-api.ts', 'browser'),
  entry(
    './backstage/server',
    'dist/node/backstage/index.d.ts',
    'src/node/backstage/index.ts',
    'node',
  ),
  entry('./cluster', 'dist/cluster/index.d.ts', 'src/cluster/index.ts', 'any'),
  entry(
    './cluster/postgres',
    'dist/cluster/postgres/index.d.ts',
    'src/cluster/postgres/index.ts',
    'any',
  ),
  entry('./cluster/tcp', 'dist/node/cluster/index.d.ts', 'src/node/cluster/index.ts', 'node'),
  entry('./rehearsal', 'dist/rehearsal/index.d.ts', 'src/rehearsal/index.ts', 'any'),
];
