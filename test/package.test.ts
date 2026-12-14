import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import { ENTRY_POINTS } from '../scripts/entry-points.ts';
import { exportsOf, program, root } from './helpers/exports.js';

// The public API, as the milestone 1 spec lists it under T6, plus the JSON check events and
// snapshots must pass (0037) and pipeToSelf's options (0038).
const MAIN_VALUES = [
  'ActorNameError',
  'ActorStoppedError',
  'ActorSystemTerminatedError',
  'AskTimeoutError',
  'NotAChildError',
  'actor',
  'consoleLogger',
  'createActorSystem',
  'isJsonValue',
  'jsonProblem',
  'realScheduler',
  'silentLogger',
  'supervise',
];
const MAIN_TYPES = [
  'ActorContext',
  'ActorDef',
  'ActorRef',
  'ActorSystem',
  'ActorSystemOptions',
  'AnyRef',
  'AskOptions',
  'EventStream',
  'JsonValue',
  'LogLevel',
  'Logger',
  'PipeOptions',
  'PipeSignal',
  'Result',
  'Scheduler',
  'Signal',
  'SpawnOptions',
  'SupervisorStrategy',
  'SystemEvent',
  'Timers',
];
const TESTKIT_VALUES = ['ManualScheduler', 'SettleTimeoutError', 'createTestKit', 'seededRandom'];
// TestProbe is a type only since T7's API review: probes come from kit.probe().
const TESTKIT_TYPES = [
  'LogEntry',
  'ManualSchedulerOptions',
  'TestKit',
  'TestKitOptions',
  'TestProbe',
];
// The milestone 2 spec's T1 and T2 names, plus NewSnapshot: the backend stamps a snapshot's
// timestamp, and milestone 5's T4 timeout error.
const PERSISTENCE_VALUES = [
  'EventValidationError',
  'EventVersionError',
  'JournalConflictError',
  'JournalSequenceError',
  'PersistenceTimeoutError',
  'inMemoryPersistence',
  'persistentActor',
  'projection',
];
const PERSISTENCE_TYPES = [
  'Effect',
  'EventOptions',
  'InMemoryPersistence',
  'Journal',
  'NewEvent',
  'NewSnapshot',
  'OffsetStore',
  'Persistence',
  'PersistenceOperation',
  'PersistentActorDef',
  'PersistentContext',
  'PersistentSignal',
  'PersistentState',
  'ProjectionOptions',
  'ProjectionState',
  'Snapshot',
  'SnapshotStore',
  'StandardSchemaV1',
  'StoredEvent',
];
// The milestone 2 spec's T6 names.
const SQLITE_VALUES = ['sqlitePersistence'];
const SQLITE_TYPES = ['SqlitePersistence'];
// The milestone 2 spec's T7 names, plus the pool's client and the query method they share, so
// a wrapper around a pool can be typed.
const POSTGRES_VALUES = ['postgresPersistence'];
const POSTGRES_TYPES = ['PgPool', 'PgPoolClient', 'PgQueryable', 'PostgresPersistence'];
// The milestone 3 spec's protocol, plus the types its frames and responses are made of, and
// milestone 4's version 2 (T9): its number, and the cluster a hello and a `cluster` frame carry.
// 1.8.0 adds coalescing, for transports that carry frames in batches (0058).
const BACKSTAGE_VALUES = ['backstage', 'coalesceFrames', 'encode', 'PROTOCOL'];
const BACKSTAGE_TYPES = [
  'ActorInfo',
  'ActorStatus',
  'BackstageClient',
  'BackstageError',
  'BackstageOptions',
  'BackstageRequest',
  'BackstageResponse',
  'BackstageSource',
  'ClusterInfo',
  'CoalesceOptions',
  'EntityTypeInfo',
  'Frame',
  'MemberInfo',
  'OmittedActor',
  'TimelineEvent',
  'WireEvent',
  'WireValue',
];
// Backstage's UI for a page to embed, for Steadfast (decision 0045).
const UI_VALUES = ['mountBackstage'];
const UI_TYPES = ['BackstageUiOptions', 'MountedBackstage', 'Panel'];
// The milestone 3 spec's server.
const SERVER_VALUES = ['serveBackstage'];
const SERVER_TYPES = ['BackstageServer', 'BackstageServerOptions'];
// The milestone 4 spec's cluster, as of T6: joining, the in-memory network and shard store, and
// sharding.
const CLUSTER_VALUES = ['inMemoryNetwork', 'inMemoryShardStore', 'joinCluster'];
const CLUSTER_TYPES = [
  'AcquireResult',
  'Cluster',
  'ClusterOptions',
  'Connection',
  'EntityType',
  'EntityTypeOptions',
  'InMemoryNetwork',
  'InMemoryNetworkOptions',
  'LeaseHolder',
  'LeaseOptions',
  'Member',
  'ShardStore',
  'Sharding',
  'Transport',
];
// The milestone 4 spec's Postgres shard store.
const CLUSTER_POSTGRES_VALUES = ['postgresShardStore'];
const CLUSTER_POSTGRES_TYPES = ['PostgresShardStore'];
// The milestone 5 spec's Rehearsal, as of T6: scenarios, fault plans, histories, invariants,
// rehearse, shrinking and replay. 1.1.0 adds faults and notes of a scenario's own (0049), and
// 1.7.0 a scenario's world (0057).
const REHEARSAL_VALUES = ['StallError', 'invariants', 'rehearse', 'replay', 'scenario'];
const REHEARSAL_TYPES = [
  'AcknowledgedWrite',
  'AcknowledgedWritesOptions',
  'Chance',
  'CompleteEntry',
  'CutFault',
  'DatabaseEntry',
  'DelayFault',
  'DiskFault',
  'DriftFault',
  'DuplicateFault',
  'EntityHandle',
  'EventEntry',
  'FailoverOptions',
  'Failure',
  'Fault',
  'FaultEntry',
  'FaultKind',
  'FaultOptions',
  'FaultPlan',
  'History',
  'HistoryEntry',
  'Invariant',
  'InvokeEntry',
  'JoinFault',
  'JournalEntry',
  'JournalEvent',
  'JumpFault',
  'KillFault',
  'LeaveFault',
  'LoseFault',
  'NetworkMode',
  'NoStaleReadsOptions',
  'NodeFaults',
  'NoteEntry',
  'OwnFault',
  'OwnFaultOptions',
  'PartitionFault',
  'PauseFault',
  'RecoversOptions',
  'RehearsalReport',
  'RehearseOptions',
  'ReorderFault',
  'Replayed',
  'ResetFault',
  'Run',
  'RunEntry',
  'RunOptions',
  'Scenario',
  'ScenarioCluster',
  'ScenarioOptions',
  'SeedResult',
  'SendEntry',
  'SetupContext',
  'SetupResult',
  'Shrunk',
  'StartEntry',
  'StopEntry',
  'Violation',
  'WorkloadContext',
  'WorldContext',
  'WorldFault',
  'WorldFaults',
  'WorldNoteEntry',
];
// The milestone 4 spec's TCP transport.
const TCP_VALUES = ['tcpTransport'];
const TCP_TYPES = ['TcpTransportOptions'];
// Each entry point's exports, values and types, by specifier: what 1.0 promises (0039).
const EXPECTED: Record<string, { values: readonly string[]; types: readonly string[] }> = {
  '@kylewillett/troupe': { values: MAIN_VALUES, types: MAIN_TYPES },
  '@kylewillett/troupe/testkit': { values: TESTKIT_VALUES, types: TESTKIT_TYPES },
  '@kylewillett/troupe/persistence': { values: PERSISTENCE_VALUES, types: PERSISTENCE_TYPES },
  '@kylewillett/troupe/persistence/sqlite': { values: SQLITE_VALUES, types: SQLITE_TYPES },
  '@kylewillett/troupe/persistence/postgres': { values: POSTGRES_VALUES, types: POSTGRES_TYPES },
  '@kylewillett/troupe/backstage': { values: BACKSTAGE_VALUES, types: BACKSTAGE_TYPES },
  '@kylewillett/troupe/backstage/ui': { values: UI_VALUES, types: UI_TYPES },
  '@kylewillett/troupe/backstage/server': { values: SERVER_VALUES, types: SERVER_TYPES },
  '@kylewillett/troupe/cluster': { values: CLUSTER_VALUES, types: CLUSTER_TYPES },
  '@kylewillett/troupe/cluster/postgres': {
    values: CLUSTER_POSTGRES_VALUES,
    types: CLUSTER_POSTGRES_TYPES,
  },
  '@kylewillett/troupe/cluster/tcp': { values: TCP_VALUES, types: TCP_TYPES },
  '@kylewillett/troupe/rehearsal': { values: REHEARSAL_VALUES, types: REHEARSAL_TYPES },
};
// The entry points of milestones 1 and 2, which later ones must not be loaded by.
const EARLY_ENTRY_POINTS = [
  '@kylewillett/troupe',
  '@kylewillett/troupe/testkit',
  '@kylewillett/troupe/persistence',
  '@kylewillett/troupe/persistence/sqlite',
  '@kylewillett/troupe/persistence/postgres',
];

/**
 * Every module URL Node resolves while it imports `specifier` from the package, in a separate
 * process, so a lazy or conditional import counts only if it actually runs.
 */
function loadedBy(specifier: string): string[] {
  const script = `
    import { registerHooks } from 'node:module';
    const seen = [];
    registerHooks({
      resolve(spec, context, next) {
        const result = next(spec, context);
        seen.push(result.url);
        return result;
      },
    });
    await import(${JSON.stringify(specifier)});
    console.log(JSON.stringify(seen));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    encoding: 'utf8',
  });
  return JSON.parse(out) as string[];
}

const sorted = (names: Iterable<string>) => [...names].sort((a, b) => a.localeCompare(b));

describe('the built package', () => {
  beforeAll(() => {
    execFileSync('npm', ['run', 'build'], { cwd: root, stdio: 'pipe' });
  }, 60_000);

  it('expects exports for exactly the shared list’s entry points', () => {
    expect(sorted(Object.keys(EXPECTED))).toEqual(sorted(ENTRY_POINTS.map((e) => e.specifier)));
  });

  it('loads every entry point by name, with exactly the spec’s runtime exports', () => {
    // A separate Node process resolves the package through its own exports map, as a user would.
    const specifiers = ENTRY_POINTS.map((e) => e.specifier);
    const script = `
      const loaded = {};
      for (const specifier of ${JSON.stringify(specifiers)}) {
        loaded[specifier] = Object.keys(await import(specifier));
      }
      console.log(JSON.stringify(loaded));
    `;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root,
      encoding: 'utf8',
    });
    const loaded = JSON.parse(out) as Record<string, string[]>;
    for (const specifier of specifiers) {
      expect(sorted(loaded[specifier] ?? []), specifier).toEqual(
        sorted(EXPECTED[specifier]?.values ?? []),
      );
    }
  });

  it('declares exactly the spec’s names, types included', () => {
    const files = ENTRY_POINTS.map((e) => `${root}${e.types}`);
    const prog = program(files);
    for (const entry of ENTRY_POINTS) {
      const expected = EXPECTED[entry.specifier];
      expect(sorted(exportsOf(prog, `${root}${entry.types}`).keys()), entry.specifier).toEqual(
        sorted([...(expected?.values ?? []), ...(expected?.types ?? [])]),
      );
    }
  });

  it('loads /rehearsal from dist/ alone, never a Node built-in', () => {
    const loaded = loadedBy('@kylewillett/troupe/rehearsal');
    expect(loaded).toContain(`file://${root}dist/rehearsal/index.js`);
    expect(loaded.filter((url) => !url.startsWith(`file://${root}dist/`))).toEqual([]);
    expect(loaded.filter((url) => url.includes('/dist/node/'))).toEqual([]);
  });

  it('loads /rehearsal from no other entry point', () => {
    for (const specifier of [
      '@kylewillett/troupe',
      '@kylewillett/troupe/testkit',
      '@kylewillett/troupe/persistence',
      '@kylewillett/troupe/backstage',
      '@kylewillett/troupe/cluster',
      '@kylewillett/troupe/cluster/postgres',
    ]) {
      const loaded = loadedBy(specifier);
      expect(loaded.length, specifier).toBeGreaterThan(1);
      expect(
        loaded.filter((url) => url.includes('/dist/rehearsal/')),
        specifier,
      ).toEqual([]);
    }
  });

  it('loads /cluster from dist/ alone, never a Node built-in', () => {
    const loaded = loadedBy('@kylewillett/troupe/cluster');
    expect(loaded).toContain(`file://${root}dist/cluster/index.js`);
    expect(loaded.filter((url) => !url.startsWith(`file://${root}dist/`))).toEqual([]);
    expect(loaded.filter((url) => url.includes('/dist/node/'))).toEqual([]);
  });

  it('loads /cluster from neither the core, /persistence nor /backstage', () => {
    for (const specifier of [
      '@kylewillett/troupe',
      '@kylewillett/troupe/persistence',
      '@kylewillett/troupe/backstage',
    ]) {
      const loaded = loadedBy(specifier);
      expect(loaded.length, specifier).toBeGreaterThan(1);
      expect(
        loaded.filter((url) => url.includes('/dist/cluster/')),
        specifier,
      ).toEqual([]);
    }
  });

  it('loads nothing from /persistence when the core is imported', () => {
    const core = loadedBy('@kylewillett/troupe');
    // The check only means something if the hook saw the core's own modules.
    expect(core).toContain(`file://${root}dist/system.js`);
    expect(core.filter((url) => url.includes('/dist/persistence/'))).toEqual([]);
  });

  it('loads /persistence from dist/, on top of the core’s internal modules', () => {
    const loaded = loadedBy('@kylewillett/troupe/persistence');
    expect(loaded).toContain(`file://${root}dist/persistence/index.js`);
    expect(loaded.every((url) => url.startsWith(`file://${root}dist/`))).toBe(true);
  });

  it('loads /persistence/sqlite from dist/ and node:sqlite', () => {
    const loaded = loadedBy('@kylewillett/troupe/persistence/sqlite');
    expect(loaded).toContain(`file://${root}dist/node/sqlite/index.js`);
    // The check below means something only if the hook sees node:sqlite when it does load.
    expect(loaded).toContain('node:sqlite');
    expect(loaded.filter((url) => !url.startsWith(`file://${root}dist/`))).toEqual(['node:sqlite']);
  });

  it('loads node:sqlite from neither the core nor /persistence', () => {
    for (const specifier of ['@kylewillett/troupe', '@kylewillett/troupe/persistence']) {
      const loaded = loadedBy(specifier);
      expect(loaded.filter((url) => url.startsWith('node:'))).toEqual([]);
      expect(loaded.filter((url) => url.includes('/dist/node/'))).toEqual([]);
    }
  });

  it('loads /persistence/postgres from dist/ alone, never pg or a Node built-in', () => {
    const loaded = loadedBy('@kylewillett/troupe/persistence/postgres');
    expect(loaded).toContain(`file://${root}dist/persistence/postgres/index.js`);
    expect(loaded.filter((url) => !url.startsWith(`file://${root}dist/`))).toEqual([]);
    // The check above means something only if the hook sees pg when it does load.
    expect(loadedBy('pg').some((url) => url.includes('/node_modules/pg/'))).toBe(true);
  });

  it('loads /cluster/postgres from dist/ alone, never pg or a Node built-in', () => {
    const loaded = loadedBy('@kylewillett/troupe/cluster/postgres');
    expect(loaded).toContain(`file://${root}dist/cluster/postgres/index.js`);
    expect(loaded.filter((url) => !url.startsWith(`file://${root}dist/`))).toEqual([]);
  });

  it('loads /cluster/postgres from neither /cluster nor /persistence/postgres', () => {
    for (const specifier of [
      '@kylewillett/troupe/cluster',
      '@kylewillett/troupe/persistence/postgres',
    ]) {
      expect(loadedBy(specifier).filter((url) => url.includes('/dist/cluster/postgres/'))).toEqual(
        [],
      );
    }
  });

  it('loads pg from neither the core nor /persistence', () => {
    for (const specifier of ['@kylewillett/troupe', '@kylewillett/troupe/persistence']) {
      const loaded = loadedBy(specifier);
      expect(loaded.filter((url) => url.includes('/node_modules/'))).toEqual([]);
      expect(loaded.filter((url) => url.includes('/dist/persistence/postgres/'))).toEqual([]);
    }
  });

  it('loads /backstage from dist/ alone, never a Node built-in', () => {
    const loaded = loadedBy('@kylewillett/troupe/backstage');
    expect(loaded).toContain(`file://${root}dist/backstage/index.js`);
    expect(loaded.filter((url) => !url.startsWith(`file://${root}dist/`))).toEqual([]);
    expect(loaded.filter((url) => url.includes('/dist/node/'))).toEqual([]);
  });

  it('loads /backstage from no other entry point', () => {
    for (const specifier of EARLY_ENTRY_POINTS) {
      const loaded = loadedBy(specifier);
      // The check only means something if the hook saw the entry point's own modules.
      expect(loaded.length, specifier).toBeGreaterThan(1);
      expect(
        loaded.filter((url) => url.includes('/dist/backstage/')),
        specifier,
      ).toEqual([]);
    }
  });

  it('loads /backstage/ui as one file, with React inside it', () => {
    // Only the entry point's own file: no React from node_modules, nothing else from dist/.
    expect(loadedBy('@kylewillett/troupe/backstage/ui')).toEqual([
      `file://${root}dist/backstage/ui/index.js`,
    ]);
    // The check above means something only if the hook sees react when it does load.
    expect(loadedBy('react').some((url) => url.includes('/node_modules/react/'))).toBe(true);
    // Production React, with JSX to match, though this test builds under Vitest's NODE_ENV.
    const js = readFileSync(`${root}dist/backstage/ui/index.js`, 'utf8');
    expect(js.includes('jsxDEV'), 'built with development JSX').toBe(false);
    // Its types name no React type, so a user needs no @types/react: they import /backstage's.
    const types = readFileSync(`${root}dist/backstage/ui/index.d.ts`, 'utf8');
    const imported = ts.preProcessFile(types, true, true).importedFiles.map((f) => f.fileName);
    expect(imported).toEqual(['../index.js']);
  });

  it('loads /backstage/ui and React from no other entry point', () => {
    for (const specifier of [
      ...EARLY_ENTRY_POINTS,
      '@kylewillett/troupe/backstage',
      '@kylewillett/troupe/backstage/server',
      '@kylewillett/troupe/cluster',
      '@kylewillett/troupe/cluster/postgres',
      '@kylewillett/troupe/cluster/tcp',
      '@kylewillett/troupe/rehearsal',
    ]) {
      const loaded = loadedBy(specifier);
      expect(loaded.length, specifier).toBeGreaterThan(1);
      expect(
        loaded.filter((url) => url.includes('/dist/backstage/ui/') || url.includes('/react')),
        specifier,
      ).toEqual([]);
    }
  });

  it('loads /backstage/server from dist/ and Node built-ins alone', () => {
    const loaded = loadedBy('@kylewillett/troupe/backstage/server');
    expect(loaded).toContain(`file://${root}dist/node/backstage/index.js`);
    // The check below means something only if the hook sees node:http when it does load.
    expect(loaded).toContain('node:http');
    expect(
      loaded.filter((url) => !url.startsWith(`file://${root}dist/`) && !url.startsWith('node:')),
    ).toEqual([]);
  });

  it('loads node:http and /backstage/server from no other entry point', () => {
    for (const specifier of [...EARLY_ENTRY_POINTS, '@kylewillett/troupe/backstage']) {
      const loaded = loadedBy(specifier);
      expect(loaded, specifier).not.toContain('node:http');
      expect(
        loaded.filter((url) => url.includes('/dist/node/backstage/')),
        specifier,
      ).toEqual([]);
    }
  });

  it('loads /cluster/tcp from dist/, node:net and node:crypto alone', () => {
    const loaded = loadedBy('@kylewillett/troupe/cluster/tcp');
    expect(loaded).toContain(`file://${root}dist/node/cluster/index.js`);
    // The check below means something only if the hook sees the built-ins when they do load.
    const builtIns = loaded.filter((url) => url.startsWith('node:'));
    expect(sorted(new Set(builtIns))).toEqual(['node:crypto', 'node:net']);
    expect(
      loaded.filter((url) => !url.startsWith(`file://${root}dist/`) && !url.startsWith('node:')),
    ).toEqual([]);
  });

  it('loads /cluster/tcp from no other entry point, and node:net from none that runs anywhere', () => {
    for (const specifier of [...EARLY_ENTRY_POINTS, '@kylewillett/troupe/backstage/server']) {
      const loaded = loadedBy(specifier);
      expect(
        loaded.filter((url) => url.includes('/dist/node/cluster/')),
        specifier,
      ).toEqual([]);
    }
    // The Backstage server uses node:net for itself, so only the any-runtime ones are checked.
    for (const specifier of [
      '@kylewillett/troupe',
      '@kylewillett/troupe/persistence',
      '@kylewillett/troupe/backstage',
    ]) {
      expect(loadedBy(specifier), specifier).not.toContain('node:net');
    }
  });

  it('packs the built UI, and serves it from dist/', async () => {
    const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      cwd: root,
      encoding: 'utf8',
    });
    const [pack] = JSON.parse(out) as { files: { path: string }[] }[];
    const files = (pack?.files ?? []).map((f) => f.path);
    expect(files).toContain('dist/backstage-ui/index.html');
    const assets = files.filter((f) => f.startsWith('dist/backstage-ui/assets/'));
    expect(assets.some((f) => f.endsWith('.js'))).toBe(true);
    expect(assets.some((f) => f.endsWith('.css'))).toBe(true);

    // The built server finds the built UI beside it, and the page's script is there too.
    const { serveBackstage } = (await import(
      `${root}dist/node/backstage/index.js`
    )) as typeof import('@kylewillett/troupe/backstage/server');
    const { createActorSystem, silentLogger } = (await import(
      `${root}dist/index.js`
    )) as typeof import('@kylewillett/troupe');
    const system = createActorSystem({ name: 'packed', logger: silentLogger });
    const server = await serveBackstage(system, { port: 0 });
    try {
      const page = await fetch(server.url);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain('<title>Backstage · Troupe</title>');
      const script = /src="\.\/(assets\/[^"]+\.js)"/.exec(html)?.[1];
      expect(script).toBeDefined();
      expect(files).toContain(`dist/backstage-ui/${String(script)}`);
      const js = await fetch(new URL(String(script), server.url));
      expect(js.status).toBe(200);
      expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    } finally {
      await server.close();
      await system.terminate();
    }
  });

  it('ships the Postgres table SQL for the default schema', async () => {
    const sql = readFileSync(`${root}dist/persistence/postgres/schema.sql`, 'utf8');
    const { postgresSchemaSql } = await import('../src/persistence/postgres/schema.js');
    expect(sql).toBe(postgresSchemaSql('troupe'));
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "troupe".events');
  });

  it('ships the shard store table SQL for the default schema', async () => {
    const sql = readFileSync(`${root}dist/cluster/postgres/schema.sql`, 'utf8');
    const { shardStoreSchemaSql } = await import('../src/cluster/postgres/schema.js');
    expect(sql).toBe(shardStoreSchemaSql('troupe'));
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS "troupe".shard_leases');
  });

  it('ships the SQLite table SQL, which makes a database the backend can use', async () => {
    const sql = readFileSync(`${root}dist/node/sqlite/schema.sql`, 'utf8');
    const dir = mkdtempSync(join(tmpdir(), 'troupe-schema-'));
    try {
      const path = join(dir, 'migrated.db');
      // As someone who manages migrations would: run the file, then open the backend on it.
      const raw = new DatabaseSync(path);
      raw.exec(sql);
      raw.close();
      const { sqlitePersistence } = (await import(
        `${root}dist/node/sqlite/index.js`
      )) as typeof import('@kylewillett/troupe/persistence/sqlite');
      const p = sqlitePersistence({ path, clock: () => 1 });
      await p.journal.append('a', 0, [{ event: 'x', version: 1, tags: ['t'] }]);
      expect((await p.journal.readByTag('t', 0, 1)).map((e) => e.event)).toEqual(['x']);
      p.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
