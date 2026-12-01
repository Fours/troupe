import { afterEach, describe, expect, it } from 'vitest';
import { actor } from '../../src/actor.js';
import { desiredOwner, shardOf } from '../../src/cluster/placement.js';
import type { EntityType, EntityTypeOptions } from '../../src/cluster/sharding.js';
import type { SystemEvent } from '../../src/types.js';
import {
  FAST,
  createTestCluster,
  type TestCluster,
  type TestClusterOptions,
  type TestNode,
} from '../helpers/cluster.js';
import { deferred, type Deferred } from '../helpers/deferred.js';

// Decision 0053: a type's handoff message. On a drain, by a rebalance or a graceful leave, each
// entity is told the message and given up to `waitMs` to stop itself, so it can finish work in
// flight that its mailbox doesn't show. Only then does the lease go. A lost lease never waits.

const open: TestCluster[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.shutdown()));
});

async function cluster(opts: TestClusterOptions = {}): Promise<TestCluster> {
  const c = await createTestCluster({ ...FAST, ...opts });
  open.push(c);
  await c.advance(2_000);
  for (const n of c.nodes) await clusterOf(n).whenUp;
  return c;
}

function clusterOf(n: TestNode) {
  const c = n.cluster;
  if (c === undefined) throw new Error(`${n.name} has no cluster`);
  return c;
}

type JobMsg =
  | { readonly type: 'work'; readonly job: string }
  | { readonly type: 'note'; readonly n: number }
  | { readonly type: 'handoff'; readonly from?: string }
  | { readonly type: 'finished'; readonly job: string };

/** What the job entities did, across every node. */
interface Seen {
  /** `<node> <id> <job>`, as each job in flight finishes. */
  readonly finished: string[];
  /** `<node> <id> <n>`, as notes arrive. */
  readonly notes: string[];
  /** The handoff messages entities were told, as they got them. */
  readonly told: { node: string; id: string; message: JobMsg }[];
  /** Each job's gate: it finishes when its gate opens. */
  readonly gates: Map<string, { readonly gate: Deferred<void>; readonly unhold: () => void }>;
  /** Lets the cluster settle while a job is in flight. */
  readonly hold: () => () => void;
}

function seen(c: TestCluster): Seen {
  return { finished: [], notes: [], told: [], gates: new Map(), hold: () => c.hold() };
}

function gate(s: Seen, job: string): Promise<void> {
  let g = s.gates.get(job);
  if (g === undefined) {
    g = { gate: deferred(), unhold: s.hold() };
    s.gates.set(job, g);
  }
  return g.gate.promise;
}

/** Lets job `job` finish. */
function finish(s: Seen, job: string): void {
  const g = s.gates.get(job);
  if (g === undefined) throw new Error(`no job ${job} has started`);
  g.gate.resolve();
  g.unhold();
}

/**
 * An entity whose `work` is a job in flight outside its mailbox, as a child's call would be. Told
 * the handoff message, it stops once its jobs have finished.
 */
function job(node: string, s: Seen) {
  return (id: string) =>
    actor<JobMsg, { readonly inFlight: readonly string[]; readonly leaving: boolean }>({
      initial: { inFlight: [], leaving: false },
      receive(state, msg, ctx) {
        switch (msg.type) {
          case 'work':
            ctx.pipeToSelf(gate(s, msg.job), () => ({ type: 'finished', job: msg.job }));
            return { ...state, inFlight: [...state.inFlight, msg.job] };
          case 'finished': {
            s.finished.push(`${node} ${id} ${msg.job}`);
            const inFlight = state.inFlight.filter((j) => j !== msg.job);
            if (state.leaving && inFlight.length === 0) ctx.stop();
            return { ...state, inFlight };
          }
          case 'note':
            s.notes.push(`${node} ${id} ${String(msg.n)}`);
            return state;
          case 'handoff':
            s.told.push({ node, id, message: msg });
            if (state.inFlight.length === 0) ctx.stop();
            return { ...state, leaving: true };
        }
      },
    });
}

const HANDOFF = { message: { type: 'handoff' } } as const;

function init(
  n: TestNode,
  s: Seen,
  opts: Partial<EntityTypeOptions<JobMsg, unknown>> | 'none' = {},
): EntityType<JobMsg> {
  const base: EntityTypeOptions<JobMsg, unknown> = {
    type: 'job',
    entity: job(n.name, s),
    shardCount: 16,
    remember: true,
  };
  return clusterOf(n).sharding.init<JobMsg, unknown>(
    opts === 'none' ? base : { ...base, handoff: HANDOFF, ...opts },
  );
}

type Acquired = Extract<SystemEvent, { type: 'shardAcquired' }>;
type Released = Extract<SystemEvent, { type: 'shardReleased' }>;

function acquired(n: TestNode): Acquired[] {
  return n.events.filter((e): e is Acquired => e.type === 'shardAcquired');
}

function released(n: TestNode): Released[] {
  return n.events.filter((e): e is Released => e.type === 'shardReleased');
}

/** Where entity `id` was spawned and stopped on a node, as event indexes. */
function lifetimes(n: TestNode, id: string): { spawned: number[]; stopped: number[] } {
  const path = new RegExp(`^/system/sharding/job/\\d+/${id}$`);
  const at = (type: string) =>
    n.events.flatMap((e, i) => (e.type === type && 'path' in e && path.test(e.path) ? [i] : []));
  return { spawned: at('spawned'), stopped: at('stopped') };
}

/** Ids of type `job` whose shards belong on `address`, among `addresses`. */
function idsOn(address: string, addresses: readonly string[], count: number): string[] {
  const out: string[] = [];
  for (let i = 0; out.length < count; i++) {
    const id = `job-${String(i)}`;
    if (desiredOwner(`job/${String(shardOf(id, 16))}`, addresses) === address) out.push(id);
  }
  return out;
}

const ADDRESSES = ['node-1', 'node-2', 'node-3'];

describe('a graceful leave with a handoff message', () => {
  it('lets each entity finish its work in flight, then moves it, with what was sent meanwhile', async () => {
    const c = await cluster();
    const s = seen(c);
    const types = c.nodes.map((n) => init(n, s));
    const [a = '', b = ''] = idsOn('node-3', ADDRESSES, 2);
    types[0]?.ref(a).tell({ type: 'work', job: 'a1' });
    types[0]?.ref(b).tell({ type: 'work', job: 'b1' });
    await c.advance(1_000);
    const third = c.node(2);
    expect(lifetimes(third, a).spawned).toHaveLength(1);
    const shardA = shardOf(a, 16);

    const left = clusterOf(third).leave();
    await c.advance(500);
    types[0]?.ref(a).tell({ type: 'note', n: 1 });
    types[1]?.ref(a).tell({ type: 'note', n: 2 });
    await c.advance(4_000);
    // Told, and still finishing: the lease stays, renewed past its ttl.
    expect(s.told.map((t) => `${t.node} ${t.id}`).sort()).toEqual(
      [`node-3 ${a}`, `node-3 ${b}`].sort(),
    );
    expect(lifetimes(third, a).stopped).toEqual([]);
    expect(released(third).filter((e) => e.shard === shardA)).toEqual([]);
    expect(s.notes).toEqual([]);

    finish(s, 'a1');
    finish(s, 'b1');
    await c.advance(4_000);
    await left;
    // The work finished where it began.
    expect(s.finished.sort()).toEqual([`node-3 ${a} a1`, `node-3 ${b} b1`].sort());
    // The entity stopped before its lease went, and started on another node without a message.
    const release = released(third).find((e) => e.shard === shardA);
    expect(release?.reason).toBe('leaving');
    const [stoppedAt = -1] = lifetimes(third, a).stopped;
    expect(stoppedAt).toBeGreaterThan(-1);
    expect(stoppedAt).toBeLessThan(third.events.indexOf(release as SystemEvent));
    const next = [0, 1].map((i) => c.node(i)).find((n) => lifetimes(n, a).spawned.length > 0);
    expect(next).toBeDefined();
    // What was sent during the drain reached the next incarnation, in order.
    expect(s.notes).toEqual([`${next?.name ?? ''} ${a} 1`, `${next?.name ?? ''} ${a} 2`]);
    // Each entity got a copy of its own.
    const [first, second] = s.told;
    expect(first?.message).toEqual(HANDOFF.message);
    expect(second?.message).toEqual(HANDOFF.message);
    expect(first?.message).not.toBe(second?.message);
    expect(first?.message).not.toBe(HANDOFF.message);
  });

  it('stops an entity that hasn’t stopped within waitMs once its mailbox is empty, and logs it', async () => {
    const c = await cluster();
    const s = seen(c);
    const types = c.nodes.map((n) => init(n, s, { handoff: { ...HANDOFF, waitMs: 3_000 } }));
    const [a = ''] = idsOn('node-3', ADDRESSES, 1);
    types[0]?.ref(a).tell({ type: 'work', job: 'never' });
    await c.advance(1_000);
    const third = c.node(2);

    const left = clusterOf(third).leave();
    await c.advance(2_800);
    expect(s.told).toHaveLength(1);
    expect(lifetimes(third, a).stopped).toEqual([]);
    await c.advance(400);
    expect(lifetimes(third, a).stopped).toHaveLength(1);
    expect(third.logs.map((l) => l.msg)).toContain(
      `sharding: /sharding/job/${a} didn't stop within handoff.waitMs (3000 ms), so it stops once its mailbox is empty`,
    );
    await c.advance(3_000);
    await left;
    expect(s.finished).toEqual([]);
    expect(released(third).find((e) => e.shard === shardOf(a, 16))?.reason).toBe('leaving');
  });

  it('stops at once when the lease is lost while it waits', async () => {
    let failRenewals = false;
    const c = await cluster({
      sharding: {
        ...FAST.sharding,
        wrapStore: (store) => ({
          ...store,
          acquire: store.acquire.bind(store),
          release: store.release.bind(store),
          holders: store.holders.bind(store),
          remember: store.remember.bind(store),
          forget: store.forget.bind(store),
          remembered: store.remembered.bind(store),
          renewAll: (holder, ttlMs) =>
            failRenewals && holder.startsWith('node-3#')
              ? Promise.reject(new Error('no renewal'))
              : store.renewAll(holder, ttlMs),
        }),
      },
    });
    const s = seen(c);
    const types = c.nodes.map((n) => init(n, s, { handoff: { ...HANDOFF, waitMs: 60_000 } }));
    const [a = ''] = idsOn('node-3', ADDRESSES, 1);
    types[0]?.ref(a).tell({ type: 'work', job: 'never' });
    await c.advance(1_000);
    const third = c.node(2);

    void clusterOf(third).leave();
    await c.advance(500);
    expect(s.told).toHaveLength(1);
    failRenewals = true;
    await c.advance(3_000);
    // FAST's ttl is 2 s: the lease ran out long before waitMs, and the entity went with it.
    expect(released(third).find((e) => e.shard === shardOf(a, 16))?.reason).toBe('leaseLost');
    expect(lifetimes(third, a).stopped).toHaveLength(1);
    expect(s.finished).toEqual([]);
  });

  it('without a handoff message, stops the entity once its mailbox is empty, its work unfinished', async () => {
    const c = await cluster();
    const s = seen(c);
    const types = c.nodes.map((n) => init(n, s, 'none'));
    const [a = ''] = idsOn('node-3', ADDRESSES, 1);
    types[0]?.ref(a).tell({ type: 'work', job: 'a1' });
    await c.advance(1_000);
    const third = c.node(2);
    const left = clusterOf(third).leave();
    await c.advance(3_000);
    await left;
    expect(s.told).toEqual([]);
    expect(lifetimes(third, a).stopped).toHaveLength(1);
    finish(s, 'a1');
    await c.advance(500);
    expect(s.finished).toEqual([]);
  });
});

describe('a rebalance with a handoff message', () => {
  it('waits for the entity’s work in flight before it releases the lease to the new node', async () => {
    const c = await createTestCluster({ ...FAST, addresses: ADDRESSES, startAll: false });
    open.push(c);
    for (const i of [0, 1]) await c.start(i);
    await c.advance(2_000);
    const s = seen(c);
    const t = init(c.node(0), s);
    init(c.node(1), s);
    const [a = ''] = idsOn('node-3', ADDRESSES, 1);
    const shard = shardOf(a, 16);
    t.ref(a).tell({ type: 'work', job: 'a1' });
    await c.advance(1_000);
    const owner = c.nodes.find((n) => acquired(n).some((e) => e.shard === shard)) as TestNode;

    await c.start(2);
    await c.advance(1_000);
    init(c.node(2), s);
    await c.advance(6_000);
    expect(s.told.map((x) => `${x.node} ${x.id}`)).toEqual([`${owner.name} ${a}`]);
    expect(released(owner).filter((e) => e.shard === shard)).toEqual([]);
    expect(acquired(c.node(2)).filter((e) => e.shard === shard)).toEqual([]);

    finish(s, 'a1');
    await c.advance(4_000);
    expect(s.finished).toEqual([`${owner.name} ${a} a1`]);
    expect(released(owner).find((e) => e.shard === shard)?.reason).toBe('handoff');
    expect(acquired(c.node(2)).map((e) => e.shard)).toContain(shard);
    expect(lifetimes(c.node(2), a).spawned).toHaveLength(1);
  });
});

describe('handoff options', () => {
  it('throws from sharding.init for a handoff it can’t use', async () => {
    const c = await cluster({ addresses: ['node-1'] });
    const sharding = clusterOf(c.node(0)).sharding;
    const entity = job('node-1', seen(c));
    const bad: Record<string, unknown>[] = [
      { handoff: 1 },
      { handoff: {} },
      { handoff: { message: undefined } },
      { handoff: { message: { type: 'handoff' }, waitMs: 0 } },
      { handoff: { message: { type: 'handoff' }, waitMs: 1.5 } },
      { handoff: { message: { type: 'handoff' }, after: 1 } },
      { handoff: { message: { type: 'handoff', at: new Date(0) } } },
      { handoff: { message: () => 1 } },
    ];
    for (const opts of bad) {
      expect(() => sharding.init({ type: 'job', entity, ...opts }), String(opts.handoff)).toThrow(
        TypeError,
      );
    }
    expect(() =>
      sharding.init({
        type: 'job',
        entity,
        handoff: { message: { type: 'handoff', n: NaN } as unknown as JobMsg },
      }),
    ).toThrow("handoff.message can't be sent");
    // A bad one registered nothing, so a good one still can.
    expect(() => sharding.init({ type: 'job', entity, handoff: HANDOFF })).not.toThrow();
  });
});
