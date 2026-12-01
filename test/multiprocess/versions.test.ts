// Two versions in one cluster (decision 0051): 0039 promises the wire protocol across a major
// version, so a cluster can be upgraded, or rolled back, a node at a time. Three nodes and a crowd
// start on one version, 1.0.0 from npm or the current build, and each node in turn leaves
// gracefully and comes back on the other. While the cluster is mixed, the upgraded node is killed
// with kill -9, and its shows fail over to nodes on the other version. Every acknowledged sale
// must be in the journal, no two incarnations of a show may write at once, and an ask may time
// out only where it would on one version: during the kill's failover, or sent the moment a
// leaving node gave its shard up when the crowd or that node ran 1.0.0, which has no farewell
// (decision 0052). A leave among current builds loses nothing, and no current node's leave waits
// for a 1.0.0 peer's answer. Default timings, as people run it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHOWS } from '../../examples/cluster/show.ts';
import { journalProblems, missingSales } from './journal.js';
import { addressOf, shardOfShow, TestCluster, type Proc, type Seen } from './harness.js';
import { prepareVersions, type Version, type Versions } from './versions.js';

/** The longest a show may go unanswered after its node is killed, as failover.test.ts has it. */
const FAILOVER_LIMIT_MS = 15_000;
/** The crowd's ask timeout: a `timeout` line is written this long after its ask was sent. */
const ASK_TIMEOUT_MS = 2_000;
/**
 * How near an ask's sending must be to a leaving node giving its shard up for its loss to be
 * 1.0.0's edge. The crowd hears of the leave a few ms after it completes. Event-loop lag on a
 * loaded runner moves the timeout line later than ASK_TIMEOUT_MS, so the window allows for it.
 */
const EDGE_MS = 500;
/** sharding.init's default rebalanceMs, the longest a leaving region waits for farewells. */
const FAREWELL_DEADLINE_MS = 2_000;

let versions: Versions;

beforeAll(() => {
  versions = prepareVersions();
});

afterAll(() => {
  versions.remove();
});

describe.each<{ name: string; from: Version; to: Version }>([
  { name: 'an upgrade from 1.0.0', from: '1.0.0', to: 'current' },
  { name: 'a rollback to 1.0.0', from: 'current', to: '1.0.0' },
])('$name, a node at a time', ({ from, to }) => {
  let cluster: TestCluster;
  const active = new Set(SHOWS.map(shardOfShow));

  beforeAll(async () => {
    const dir = versions.dir(from);
    cluster = await TestCluster.start({
      askTimeoutMs: ASK_TIMEOUT_MS,
      dirs: { nodes: [dir, dir, dir], crowd: dir },
    });
  }, 60_000);

  afterAll(async () => {
    await cluster.close();
  });

  /** The shows whose shards `node` holds now. */
  const showsOn = (node: Proc): string[] => {
    const holders = cluster.holders();
    return SHOWS.filter((show) => holders.get(shardOfShow(show)) === node.key);
  };

  /** Whether every show has an ack since `since`, from a node other than `not`. */
  const answeredSince = (since: number, not?: string): boolean =>
    SHOWS.every((show) =>
      cluster
        .acks(since)
        .some((a) => a.line['show'] === show && addressOf(String(a.line['inc'])) !== not),
    );

  /**
   * The crowd's asks that failed, or timed out for a reason one version wouldn't have: sent
   * neither in `failover`, the kill's window, nor within EDGE_MS of a leaving node releasing the
   * show's shard where the crowd or that node ran 1.0.0. Each loss explained is counted in
   * `explained`.
   */
  const unexplained = (
    failover: { from: number; to: number },
    explained: { failover: number; leaving: number },
  ): Seen[] => {
    const old = versions.reports('1.0.0');
    const byHolder = versionOf();
    const crowdOld = cluster.crowd.version === old;
    const leaving = cluster.seen.filter(
      (s) =>
        s.line.ev === 'shardReleased' &&
        s.line['reason'] === 'leaving' &&
        (crowdOld || byHolder.get(String(s.line['node'])) === old),
    );
    return cluster.seen.filter((s) => {
      if (s.from !== 'crowd') return false;
      if (s.line.ev === 'error') return true;
      if (s.line.ev !== 'timeout') return false;
      const sent = s.at - ASK_TIMEOUT_MS;
      if (sent >= failover.from && sent <= failover.to) {
        explained.failover++;
        return false;
      }
      const shard = shardOfShow(String(s.line['show']));
      if (leaving.some((r) => r.line['shard'] === shard && Math.abs(sent - r.at) <= EDGE_MS)) {
        explained.leaving++;
        return false;
      }
      return true;
    });
  };

  /** The version of Troupe that each incarnation of a node loaded, by holder name. */
  const versionOf = (): Map<string, string> => {
    const out = new Map<string, string>();
    for (const { line } of cluster.seen) {
      if (line.ev === 'up') out.set(String(line['node']), String(line['version']));
    }
    return out;
  };

  /** The versions that answered the acks in `seen`: an ack's `inc` is `<holder>:<n>`. */
  const versionsAnswering = (seen: readonly Seen[]): Set<string> => {
    const byHolder = versionOf();
    const inc = (s: Seen) => String(s.line['inc']);
    return new Set(seen.map((s) => String(byHolder.get(inc(s).slice(0, inc(s).lastIndexOf(':'))))));
  };

  /**
   * How long a current node took to leave once its shards had gone: from its last shard released
   * to its `left` line. Waiting out the farewell deadline for a 1.0.0 peer would take longer.
   */
  const farewells: number[] = [];
  const recordFarewell = (node: Proc, since: number): void => {
    const lines = cluster.seen.slice(since).filter((s) => s.from === node.name);
    const releases = lines.filter((s) => s.line.ev === 'shardReleased').map((s) => s.at);
    const left = lines.find((s) => s.line.ev === 'left');
    if (releases.length === 0 || left === undefined) return;
    farewells.push(left.at - Math.max(...releases));
  };

  /** Stops `node` gracefully, starts it on `version`, and waits for its shards and shows. */
  const replace = async (node: Proc, version: Version): Promise<number> => {
    const since = cluster.seen.length;
    const leaver = node.version;
    expect(await node.stop()).toBe(0);
    if (leaver === versions.reports('current')) recordFarewell(node, since);
    await cluster.restart(node, 30_000, versions.dir(version));
    expect(node.version).toBe(versions.reports(version));
    await cluster.until(
      `every show answered with ${node.name} on ${version}`,
      () => cluster.placed(active) && answeredSince(since),
      60_000,
      () => cluster.misplaced(active),
    );
    return since;
  };

  it(`keeps every sale, and fails over across versions`, async () => {
    await cluster.until(
      'every show answered from its desired owner',
      () => answeredSince(0) && cluster.placed(active),
      60_000,
      () => cluster.misplaced(active),
    );
    for (const proc of [...cluster.nodes, cluster.crowd]) {
      expect(proc.version).toBe(versions.reports(from));
    }
    // The busiest node first, so the kill below has shows to fail over. Back at its address, it
    // takes back the same shards.
    const [first, second, third] = [...cluster.nodes].sort(
      (a, b) => showsOn(b).length - showsOn(a).length,
    );
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error('three nodes');
    }

    // One node on the other version, two on the first.
    const mixed = await replace(first, to);

    // Kill it with no warning: its shows fail over to the two nodes on the other version.
    const victimShows = showsOn(first);
    expect(victimShows.length).toBeGreaterThan(0);
    const killed = cluster.seen.length;
    const killedAt = performance.now();
    // Asks sent from a timeout before the kill, which may have reached it, until it's back.
    const failover = { from: killedAt - ASK_TIMEOUT_MS, to: Infinity };
    await first.kill();
    const back = new Map<string, number>();
    await cluster.until(
      "the killed node's shows answered by the other version",
      () => {
        for (const ack of cluster.acks(killed)) {
          const show = String(ack.line['show']);
          if (back.has(show) || !victimShows.includes(show)) continue;
          if (addressOf(String(ack.line['inc'])) !== first.address) {
            back.set(show, ack.at - killedAt);
          }
        }
        return back.size === victimShows.length;
      },
      FAILOVER_LIMIT_MS + 15_000,
    );
    console.info(
      `${from} → ${to}, failover after kill -9, ms: ${[...back]
        .map(([s, ms]) => `${s} ${String(Math.round(ms))}`)
        .join(', ')}`,
    );
    for (const ms of back.values()) expect(ms).toBeLessThanOrEqual(FAILOVER_LIMIT_MS);
    await cluster.restart(first, 30_000, versions.dir(to));
    expect(first.version).toBe(versions.reports(to));
    await cluster.until(
      'every shard on its desired owner after the restart',
      () => cluster.placed(active),
      60_000,
      () => cluster.misplaced(active),
    );
    failover.to = performance.now();

    // The rest of the roll: two on the other version, then all three.
    await replace(second, to);
    const last = await replace(third, to);

    // While the cluster was mixed, both versions answered the crowd.
    const answered = versionsAnswering(
      cluster.seen.slice(mixed, last).filter((s) => s.from === 'crowd' && s.line.ev === 'ack'),
    );
    expect([...answered].sort()).toEqual([versions.reports(from), versions.reports(to)].sort());

    await cluster.stopAll();
    // Only the losses one version has too: the failover's, and 1.0.0's edge at a leave. After
    // stopAll, since the crowd stops only once every customer's last ask has finished.
    const explained = { failover: 0, leaving: 0 };
    expect(unexplained(failover, explained)).toEqual([]);
    console.info(
      `${from} → ${to}, asks timed out: ${String(explained.failover)} in the failover, ` +
        `${String(explained.leaving)} sent as a leaving node on 1.0.0, or to a crowd on ` +
        `1.0.0, gave up their shard; ` +
        (farewells.length === 0
          ? 'no current node left'
          : `current nodes left ${farewells.map((ms) => `${String(Math.round(ms))} ms`).join(', ')} after their last shard`),
    );
    // In the rollback, the current nodes leave, the last two with 1.0.0 nodes among their peers,
    // which are never waited for. The first, the busiest, always has shards to give up.
    if (from === 'current') expect(farewells.length).toBeGreaterThan(0);
    for (const ms of farewells) expect(ms).toBeLessThan(FAREWELL_DEADLINE_MS);

    // Every acknowledged sale is in the journal, and no two incarnations of a show overlapped.
    const rows = await cluster.journal();
    const acked = cluster.acks().map((a) => String(a.line['saleId']));
    expect(acked.length).toBeGreaterThan(100);
    expect(missingSales(rows, acked)).toEqual([]);
    expect(journalProblems(rows)).toEqual([]);
    expect(cluster.conflicts()).toEqual([]);
  }, 300_000);
});
