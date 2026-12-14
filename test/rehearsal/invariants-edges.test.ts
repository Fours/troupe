import { describe, expect, it } from 'vitest';
import { desiredOwner } from '../../src/cluster/placement.js';
import type {
  CompleteEntry,
  EventEntry,
  FaultEntry,
  History,
  HistoryEntry,
  InvokeEntry,
  JournalEvent,
  RunEntry,
  SendEntry,
} from '../../src/rehearsal/history.js';
import {
  checkInvariants,
  instances,
  invariants,
  ms,
  pastTheMargin,
  type Invariant,
  type Violation,
} from '../../src/rehearsal/invariants.js';
import type { JsonValue } from '../../src/json.js';
import type { Fault, FaultPlan } from '../../src/rehearsal/plan.js';

// Milestone 6, T2: each invariant on histories built by hand, at the edges festival night's runs
// rarely reach: a pause that never ends, a handover in the same ms, a release from a node that no
// longer holds the shard, two deliveries in one ms, an operation begun exactly at a bound. Mutation
// testing (decision 0047) found each of these untested: a mutant at that edge passed every run in
// invariants.test.ts. Every violation is checked whole, message and all, since the message is
// what a user reads when a run fails. Each invariant is built inside its test, since Stryker turns
// a mutant on only once a test file has loaded.

/** A history: the run entry, then `entries` in order of time, keeping the given order in a tie. */
function history(entries: readonly HistoryEntry[], run: Partial<RunEntry> = {}): History {
  const first: RunEntry = {
    kind: 'run',
    time: 0,
    seed: 1,
    mode: 'contract',
    nodes: ['n1', 'n2', 'n3'],
    spares: [],
    clients: ['crowd'],
    durationMs: 10_000,
    quietFrom: 10_000,
    leases: { ttlMs: 1_000, renewMs: 250, marginMs: 100 },
    plan: [],
    ...run,
  };
  return [first, ...[...entries].sort((a, b) => a.time - b.time)];
}

const UID: Readonly<Record<string, number>> = { n1: 1, n2: 2, n3: 3, crowd: 9 };
const start = (time: number, node: string, inc = 0, uid = UID[node] ?? 0): HistoryEntry => ({
  kind: 'start',
  time,
  node,
  inc,
  uid,
  driftPpm: 0,
});
const stop = (time: number, node: string, inc = 0): HistoryEntry => ({
  kind: 'stop',
  time,
  node,
  inc,
  why: 'killed',
});
/** Everyone up at 0, as each other's members, from 10. */
const everyone = (nodes: readonly string[] = ['n1', 'n2', 'n3', 'crowd']): HistoryEntry[] => [
  ...nodes.map((n) => start(0, n)),
  ...nodes.flatMap((viewer) => nodes.map((m) => memberUp(10, viewer, m))),
];
const event = (
  time: number,
  node: string,
  e: Readonly<Record<string, JsonValue>>,
  inc = 0,
): EventEntry => ({
  kind: 'event',
  time,
  node,
  inc,
  event: { at: time, ...e } as EventEntry['event'],
});
const path = (entity: string, shard: number): string => {
  const [type, id] = entity.split('/');
  return `/system/sharding/${String(type)}/${String(shard)}/${String(id)}`;
};
const spawned = (time: number, node: string, entity = 't/x', shard = 0, inc = 0): EventEntry =>
  event(time, node, { type: 'spawned', path: path(entity, shard) }, inc);
const stopped = (time: number, node: string, entity = 't/x', shard = 0, inc = 0): EventEntry =>
  event(time, node, { type: 'stopped', path: path(entity, shard) }, inc);
const delivered = (time: number, node: string, message: JsonValue, entity = 't/x'): EventEntry =>
  event(time, node, { type: 'delivered', path: path(entity, 0), message });
const holder = (node: string): string => `${node}#${String(UID[node])}`;
const acquired = (time: number, node: string, shard = 0): EventEntry =>
  event(time, node, {
    type: 'shardAcquired',
    entityType: 't',
    shard,
    node: holder(node),
    token: 1,
  });
const released = (time: number, node: string, reason = 'handoff', shard = 0): EventEntry =>
  event(time, node, {
    type: 'shardReleased',
    entityType: 't',
    shard,
    node: holder(node),
    token: 1,
    reason,
  });
const memberEvent = (type: string) => (time: number, viewer: string, member: string) =>
  event(time, viewer, { type, address: member, uid: UID[member] ?? 0 });
const memberUp = memberEvent('memberUp');
const fault = (time: number, index: number, phase: 'begin' | 'end', f: Fault): FaultEntry => ({
  kind: 'fault',
  time,
  index,
  phase,
  fault: f,
});
/** A fault from `from` to `to`, or one that never ends. */
const faultSpan = (index: number, f: Fault, from: number, to?: number): FaultEntry[] => [
  fault(from, index, 'begin', f),
  ...(to === undefined ? [] : [fault(to, index, 'end', f)]),
];
const pause = (node: string, from: number, to?: number, index = 0): FaultEntry[] =>
  faultSpan(index, { at: from, pause: node, ms: (to ?? from + 1) - from }, from, to);
const partition = (from: number, to?: number, index = 0): FaultEntry[] =>
  faultSpan(
    index,
    { at: from, partition: [['n1'], ['n2']], ms: (to ?? from + 1) - from },
    from,
    to,
  );
const kill = (node: string, at: number, index = 0): HistoryEntry[] => [
  fault(at, index, 'begin', { at, kill: node, restartAfterMs: 3_000 }),
  stop(at, node),
];

interface Op {
  readonly op: number;
  readonly name?: string;
  readonly entity?: string;
  readonly at: number;
  /** What it sends, at `at`, if anything. */
  readonly message?: JsonValue;
  /** When it completes, if it does. */
  readonly done?: number;
  readonly outcome?: CompleteEntry['outcome'];
  readonly reply?: JsonValue;
  readonly error?: string;
}

/** An operation from the crowd: invoked, and maybe a send and a completion. */
function op(o: Op): HistoryEntry[] {
  const [type = '', id = ''] = (o.entity ?? 't/x').split('/');
  const invoke: InvokeEntry = {
    kind: 'invoke',
    time: o.at,
    op: o.op,
    client: 'crowd',
    name: o.name ?? 'put',
    entity: { type, id },
  };
  const out: HistoryEntry[] = [invoke];
  if (o.message !== undefined) {
    const send: SendEntry = {
      kind: 'send',
      time: o.at,
      op: o.op,
      client: 'crowd',
      message: o.message,
    };
    out.push(send);
  }
  if (o.done !== undefined) {
    out.push({
      kind: 'complete',
      time: o.done,
      op: o.op,
      outcome: o.outcome ?? 'ok',
      ...(o.reply === undefined ? {} : { reply: o.reply }),
      ...(o.error === undefined ? {} : { error: o.error }),
    });
  }
  return out;
}

const journal = (time: number, events: readonly JournalEvent[]): HistoryEntry => ({
  kind: 'journal',
  time,
  events,
});

describe('ms', () => {
  it('separates every group of thousands', () => {
    expect(ms(1_234_567)).toBe('1,234,567');
    expect(ms(999)).toBe('999');
    expect(ms(Infinity)).toBe('Infinity');
  });
});

describe('instances', () => {
  it('ends only the stopped incarnation’s instances when a process ends', () => {
    // node and inc both matter: n1's first incarnation never logged its stop, and n2 is on its
    // second incarnation.
    const h = history([
      start(0, 'n1'),
      start(0, 'n2'),
      stop(10, 'n2'),
      start(20, 'n2', 1, 4),
      spawned(100, 'n1', 't/x'),
      spawned(100, 'n2', 't/y', 1, 1),
      start(200, 'n1', 1, 5),
      stop(300, 'n1', 1),
    ]);
    expect(instances(h).map((i) => [i.entity, i.holder, i.from, i.to])).toEqual([
      ['t/x', 'n1#1', 100, Infinity],
      ['t/y', 'n2#4', 100, Infinity],
    ]);
  });

  it('ends at a lost lease only the instances of that node, incarnation, type and shard', () => {
    const lost = event(500, 'n1', {
      type: 'shardReleased',
      entityType: 't',
      shard: 0,
      node: 'n1#1',
      token: 1,
      reason: 'leaseLost',
    });
    const h = history([
      start(0, 'n1'),
      start(0, 'n2'),
      spawned(100, 'n1', 't/x', 0),
      spawned(100, 'n1', 't/y', 1),
      spawned(100, 'n1', 'u/x', 0),
      spawned(100, 'n2', 't/z', 0),
      start(200, 'n1', 1, 5),
      spawned(300, 'n1', 't/w', 0, 1),
      lost,
    ]);
    expect(instances(h).map((i) => [i.entity, i.holder, i.to])).toEqual([
      ['t/x', 'n1#1', 500],
      ['t/y', 'n1#1', Infinity],
      ['u/x', 'n1#1', Infinity],
      ['t/z', 'n2#2', Infinity],
      ['t/w', 'n1#5', Infinity],
    ]);
  });
});

describe('oneLiveInstance at its edges', () => {
  const check = (entries: readonly HistoryEntry[]): readonly Violation[] =>
    invariants.oneLiveInstance().check(history([start(0, 'n1'), start(0, 'n2'), ...entries]));
  const overlap = (from: number, to: number, entity = 't/x'): Violation => ({
    invariant: 'oneLiveInstance',
    message: `${entity} ran on n1#1 and n2#2 from ${ms(from)} to ${to === Infinity ? 'the end' : ms(to)}`,
    time: from,
    until: to,
    nodes: ['n1#1', 'n2#2'],
    entity,
  });

  it('passes a handover in the same ms', () => {
    expect(check([spawned(100, 'n1'), stopped(200, 'n1'), spawned(200, 'n2')])).toEqual([]);
  });

  it('counts an instance live once its node’s pause ends, to the end of the run', () => {
    expect(check([spawned(100, 'n1'), ...pause('n1', 200, 400), spawned(300, 'n2')])).toEqual([
      overlap(400, Infinity),
    ]);
  });

  it('counts an instance paused for good as live only until its pause began', () => {
    // Another fault, which ended, comes first, so finding the pause's end has two to tell apart.
    const entries = [
      ...partition(50, 150, 0),
      spawned(100, 'n1'),
      ...pause('n1', 200, undefined, 1),
      spawned(300, 'n2'),
    ];
    expect(check(entries)).toEqual([]);
  });

  it('finds the first overlap, before a pause, and counts a pause before an instance as nothing', () => {
    expect(check([spawned(100, 'n1'), spawned(150, 'n2'), ...pause('n1', 300, 500)])).toEqual([
      overlap(150, 300),
    ]);
    expect(check([...pause('n1', 10, 50), spawned(100, 'n1'), spawned(150, 'n2')])).toEqual([
      overlap(150, Infinity),
    ]);
  });

  it('never counts one holder twice', () => {
    // A second `spawned` on the same incarnation, with no `stopped` between.
    expect(check([spawned(100, 'n1'), spawned(200, 'n1')])).toEqual([]);
  });

  it('lists violations in order of time', () => {
    const entries = [
      spawned(100, 'n1', 't/a'),
      spawned(110, 'n1', 't/b'),
      spawned(120, 'n1', 't/c'),
      spawned(300, 'n2', 't/c'),
      spawned(500, 'n2', 't/a'),
      spawned(200, 'n2', 't/b'),
    ];
    expect(check(entries).map((v) => v.entity)).toEqual(['t/b', 't/c', 't/a']);
  });
});

describe('acknowledgedWritesKept at its edges', () => {
  const stream = (persistenceId: string, seqs: readonly number[]): JournalEvent[] =>
    seqs.map((seq) => ({ persistenceId, seq, event: seq }));

  it('reads a journal stream in any order, and finds a gap at its start', () => {
    const check = (seqs: number[]) =>
      invariants.acknowledgedWritesKept().check(history([journal(900, stream('p', seqs))]));
    expect(check([2, 1, 3])).toEqual([]);
    expect(check([3, 10, 2, 1])).toEqual([
      expect.objectContaining({ message: "p's journal goes 3, 10: event 4 isn't there" }),
    ]);
    expect(check([2, 3])).toEqual([
      {
        invariant: 'acknowledgedWritesKept',
        message: "p's journal goes 2: event 1 isn't there",
        time: 900,
        entity: 'p',
      },
    ]);
  });

  it('counts every ok reply as acknowledged by default', () => {
    const h = history([
      ...op({ op: 1, at: 100, message: 'a', done: 300, reply: 'ok' }),
      journal(900, []),
    ]);
    expect(
      invariants.acknowledgedWritesKept({ write: ['put', 'take'], kept: () => false }).check(h),
    ).toEqual([
      {
        invariant: 'acknowledgedWritesKept',
        message: "t/x acknowledged put 1 from crowd at 300, and the journal doesn't have it",
        time: 300,
        nodes: ['crowd'],
        entity: 't/x',
      },
    ]);
  });

  it('checks the operations’ names where they are passed in', () => {
    const kept = (): boolean => true;
    expect(() => invariants.acknowledgedWritesKept({ write: [], kept })).toThrow(
      /^acknowledgedWritesKept: write must be an operation's name or a list of them, got $/,
    );
    expect(() => invariants.acknowledgedWritesKept({ write: ['put', 1 as never], kept })).toThrow(
      /^acknowledgedWritesKept: write must be an operation's name or a list of them, got put,1$/,
    );
  });
});

describe('noStaleReads at its edges', () => {
  const fresh = (): Invariant =>
    invariants.noStaleReads({
      read: ['get', 'peek'],
      write: 'put',
      position: (reply) => (typeof reply === 'number' ? reply : undefined),
    });

  it('counts only writes completed before the read began, not in the same ms', () => {
    const h = history([
      ...op({ op: 1, at: 10, done: 100, reply: 5 }),
      ...op({ op: 2, name: 'get', at: 100, done: 120, reply: 3 }),
    ]);
    expect(fresh().check(h)).toEqual([]);
  });

  it('compares a read with the furthest write before it, not the last to complete', () => {
    // One put reached 5 and completed at 60, the other reached only 3 and completed at 70,
    // whichever began first.
    const furthest = (op1: Op, op2: Op): History =>
      history([...op(op1), ...op(op2), ...op({ op: 3, name: 'peek', at: 80, done: 90, reply: 4 })]);
    const h = furthest(
      { op: 1, at: 10, done: 70, reply: 3 },
      { op: 2, at: 20, done: 60, reply: 5 },
    );
    const reversed = furthest(
      { op: 1, at: 10, done: 60, reply: 5 },
      { op: 2, at: 20, done: 70, reply: 3 },
    );
    expect(fresh().check(reversed)).toEqual(fresh().check(h));
    expect(fresh().check(h)).toEqual([
      {
        invariant: 'noStaleReads',
        message: "t/x's peek from crowd at 80 saw 4, but a put that completed at 60 had reached 5",
        time: 80,
        until: 90,
        nodes: ['crowd'],
        entity: 't/x',
      },
    ]);
  });

  it('names the first write to reach the furthest position', () => {
    const h = history([
      ...op({ op: 1, at: 10, done: 60, reply: 5 }),
      ...op({ op: 2, at: 20, done: 65, reply: 5 }),
      ...op({ op: 3, name: 'get', at: 80, done: 90, reply: 4 }),
    ]);
    expect(
      fresh()
        .check(h)
        .map((v) => v.message),
    ).toEqual(["t/x's get from crowd at 80 saw 4, but a put that completed at 60 had reached 5"]);
  });

  it('checks its options where they are passed in, saying which', () => {
    const position = (): number => 0;
    expect(fresh().name).toBe('noStaleReads');
    expect(() => invariants.noStaleReads({ read: [1 as never], write: 'w', position })).toThrow(
      /^noStaleReads: read must be an operation's name or a list of them, got 1$/,
    );
    expect(() => invariants.noStaleReads({ read: 'r', write: [], position })).toThrow(
      /^noStaleReads: write must be /,
    );
    expect(() => invariants.noStaleReads({ read: 'r', write: 'w', position: 1 as never })).toThrow(
      /^noStaleReads: position must be a function, got 1$/,
    );
  });
});

describe('atMostOnce at its edges', () => {
  it('counts only deliveries, not an entity’s other events', () => {
    const h = history([
      start(0, 'n1'),
      ...op({ op: 1, at: 100, message: null }),
      spawned(110, 'n1'),
      delivered(120, 'n1', null),
    ]);
    expect(invariants.atMostOnce().check(h)).toEqual([]);
  });

  it('names the operation whose message came twice', () => {
    const h = history([
      start(0, 'n1'),
      ...op({ op: 1, at: 100, message: 'a' }),
      ...op({ op: 2, at: 100, message: 'b' }),
      delivered(200, 'n1', 'a'),
      delivered(200, 'n1', 'b'),
      delivered(300, 'n1', 'b'),
    ]);
    expect(invariants.atMostOnce().check(h)).toEqual([
      {
        invariant: 'atMostOnce',
        message: "t/x got put 2's message 2 times, at 300 on n1#1 the last, and it was sent 1",
        time: 300,
        nodes: ['n1#1'],
        entity: 't/x',
      },
    ]);
  });
});

describe('orderPerPair at its edges', () => {
  // The crowd sends a, then b, to t/x on n1, which has held shard 0 since 100: settled from 1,100,
  // a lease's TTL later.
  const sends = (at: number): HistoryEntry[] => [
    ...op({ op: 1, at, message: 'a' }),
    ...op({ op: 2, at: at + 10, message: 'b' }),
  ];
  const settled: HistoryEntry[] = [...everyone(), acquired(100, 'n1'), spawned(150, 'n1')];
  const swapped = (at = 2_000): HistoryEntry[] => [
    ...sends(at),
    delivered(at + 20, 'n1', 'b'),
    delivered(at + 30, 'n1', 'a'),
  ];
  const check = (entries: readonly HistoryEntry[]): readonly Violation[] =>
    invariants.orderPerPair().check(history(entries));
  const violation = (at = 2_000, b = at + 20, a = at + 30): Violation => ({
    invariant: 'orderPerPair',
    message: `crowd to t/x: put 2, sent at ${ms(at + 10)}, was delivered on n1#1 at ${ms(b)}, before put 1, sent earlier at ${ms(at)}`,
    time: b,
    until: a,
    nodes: ['crowd', 'n1#1'],
    entity: 't/x',
  });

  it('fails a swap on a settled shard, and passes the same messages in order', () => {
    expect(check([...settled, ...swapped()])).toEqual([violation()]);
    expect(
      check([
        ...settled,
        ...sends(2_000),
        delivered(2_020, 'n1', 'a'),
        delivered(2_030, 'n1', 'b'),
      ]),
    ).toEqual([]);
  });

  it('goes by each message’s first delivery', () => {
    const entries = [
      ...settled,
      ...sends(2_000),
      delivered(2_020, 'n1', 'a'),
      delivered(2_030, 'n1', 'b'),
      delivered(2_040, 'n1', 'a'),
    ];
    expect(check(entries)).toEqual([]);
  });

  it('has no order to check between two sends of one message', () => {
    // Found by mutation testing: the two sends' first deliveries were the same delivery, which
    // came "before" itself.
    const entries = [
      ...settled,
      ...op({ op: 1, at: 2_000, message: 'a' }),
      ...op({ op: 2, at: 2_010, message: 'a' }),
      delivered(2_020, 'n1', 'a'),
      delivered(2_030, 'n1', 'a'),
    ];
    expect(check(entries)).toEqual([]);
  });

  it('checks from a lease’s TTL after the shard came to where it was delivered', () => {
    expect(check([...settled, ...swapped(1_000)])).toEqual([]);
    expect(check([...settled, ...swapped(1_100)])).toEqual([violation(1_100)]);
  });

  it('waits for every earlier holder to let the shard go, by a release or by ending', () => {
    // n2 held the shard from 50 until 900, overlapping n1 from 700: settled from 1,900.
    const handover = (ends: readonly HistoryEntry[], at: number): HistoryEntry[] => [
      ...everyone(),
      acquired(50, 'n2'),
      acquired(700, 'n1'),
      spawned(750, 'n1'),
      ...ends,
      ...swapped(at),
    ];
    for (const ends of [[released(900, 'n2')], [stop(900, 'n2')]]) {
      expect(check(handover(ends, 1_800))).toEqual([]);
      expect(check(handover(ends, 2_000))).toEqual([violation()]);
    }
    // Once n2 has let go, its stop later changes nothing.
    expect(check(handover([released(900, 'n2'), stop(1_500, 'n2')], 2_000))).toEqual([violation()]);
  });

  it('never counts a shard settled while another node still holds it', () => {
    // n3 took the shard at 600 and never let go; n2's stop ends only n2's hold.
    const entries = [
      ...everyone(),
      acquired(50, 'n2'),
      acquired(600, 'n3'),
      acquired(700, 'n1'),
      spawned(750, 'n1'),
      stop(900, 'n2'),
      ...swapped(),
    ];
    expect(check(entries)).toEqual([]);
  });

  it('counts a hold that began after the delivery as nothing, and one in the same ms', () => {
    expect(check([...settled, ...swapped(), acquired(5_000, 'n3')])).toEqual([violation()]);
    expect(check([...settled, ...swapped(), acquired(2_030, 'n3')])).toEqual([]);
  });

  it('leaves out a pair with a fault under way from the first send to the last delivery', () => {
    const at = (faults: readonly HistoryEntry[]): readonly Violation[] =>
      check([...settled, ...faults, ...swapped()]);
    // Before the first send, after the last delivery, or ended: quiet.
    expect(at(partition(500, 1_500))).toEqual([violation()]);
    expect(at(partition(1_500, 1_999))).toEqual([violation()]);
    expect(at(partition(2_100, 2_200))).toEqual([violation()]);
    // Under way at some point in between, up to the very ms, or never ended: left out.
    expect(at(partition(1_900, 2_500))).toEqual([]);
    expect(at(partition(400, 2_000))).toEqual([]);
    expect(at(partition(2_030, 2_100))).toEqual([]);
    expect(at(partition(1_900))).toEqual([]);
  });

  it('checks only deliveries to one instance', () => {
    // t/x stops at 2,025 and starts again on n1 at 2,026: b went to the first instance, a to the
    // second. n2's t/x and n1's t/y, spawned first, are no instance of n1's t/x.
    const twoInstances = [
      ...everyone(),
      acquired(100, 'n1'),
      spawned(120, 'n2'),
      spawned(120, 'n1', 't/y'),
      spawned(150, 'n1'),
      stopped(2_025, 'n1'),
      spawned(2_026, 'n1'),
      ...swapped(),
    ];
    expect(check(twoInstances)).toEqual([]);
    // With no instance at all, there's nothing to check either.
    expect(check([...everyone(), acquired(100, 'n1'), ...swapped()])).toEqual([]);
  });

  it('counts a delivery in its instance’s first and last ms', () => {
    const first = [...everyone(), acquired(100, 'n1'), ...sends(2_000), spawned(2_020, 'n1')];
    expect(check([...first, delivered(2_020, 'n1', 'b'), delivered(2_030, 'n1', 'a')])).toEqual([
      violation(),
    ]);
    const last = [
      ...settled,
      ...sends(2_000),
      delivered(2_020, 'n1', 'b'),
      delivered(2_030, 'n1', 'a'),
      stopped(2_030, 'n1'),
      spawned(2_030, 'n1'),
    ];
    expect(check(last)).toEqual([violation()]);
  });

  it('goes by the history’s order for deliveries in the same ms', () => {
    const tie = (first: string, second: string): HistoryEntry[] => [
      ...settled,
      ...sends(2_000),
      delivered(2_020, 'n1', first),
      delivered(2_020, 'n1', second),
    ];
    expect(check(tie('b', 'a'))).toEqual([violation(2_000, 2_020, 2_020)]);
    expect(check(tie('a', 'b'))).toEqual([]);
  });
});

describe('recovers at its edges', () => {
  // n1 and n2 host, and the crowd is a client. A kill from 100 to 200 heals at 200, so with
  // 1,000 ms to recover the check is at 1,200.
  const NODES = ['n1', 'n2', 'crowd'];
  const healed = [
    ...everyone(NODES),
    fault(100, 0, 'begin', { at: 100, kill: 'n3', restartAfterMs: 100 }),
    fault(200, 0, 'end', { at: 100, kill: 'n3', restartAfterMs: 100 }),
  ];
  const check = (entries: readonly HistoryEntry[], run: Partial<RunEntry> = {}) =>
    invariants
      .recovers({ withinMs: 1_000 })
      .check(history([...entries, journal(5_000, [])], { nodes: ['n1', 'n2'], ...run }));
  const table = (viewer: string, up: string, time = 1_200): Violation => ({
    invariant: 'recovers',
    message: `at ${ms(time)}, ${holder(viewer)} had ${up} up, where crowd#9, n1#1, n2#2 were running`,
    time,
    nodes: [holder(viewer)],
  });

  it('passes a healed cluster, whatever order its members came up in', () => {
    expect(check(healed)).toEqual([]);
    const reversed = [
      ...NODES.map((n) => start(0, n)),
      ...NODES.flatMap((viewer) => [...NODES].reverse().map((m) => memberUp(10, viewer, m))),
    ];
    expect(check(reversed)).toEqual([]);
  });

  it('counts a member leaving or down as not up', () => {
    for (const type of ['memberLeaving', 'memberDown']) {
      const entries = [...healed, memberEvent(type)(500, 'n1', 'n2')];
      expect(check(entries)).toEqual([table('n1', 'crowd#9, n1#1')]);
    }
    expect(check([...healed, memberEvent('memberRemoved')(500, 'n1', 'n2')])).toEqual([
      table('n1', 'crowd#9, n1#1'),
    ]);
  });

  it('says when a node has no one up', () => {
    const entries = [
      ...NODES.map((n) => start(0, n)),
      ...['n1', 'n2'].flatMap((viewer) => NODES.map((m) => memberUp(10, viewer, m))),
      ...healed.filter((e) => e.kind === 'fault'),
    ];
    expect(check(entries)).toEqual([table('crowd', 'no one')]);
  });

  it('counts what happened in the ms it checks, and goes by the last fault’s end', () => {
    // The crowd hears of n2 only at 1,200, the moment of the check.
    const late = [
      ...NODES.map((n) => start(0, n)),
      ...NODES.flatMap((viewer) =>
        NODES.map((m) => memberUp(viewer === 'crowd' && m === 'n2' ? 1_200 : 10, viewer, m)),
      ),
      ...healed.filter((e) => e.kind === 'fault'),
    ];
    expect(check(late)).toEqual([]);
    // A fault begun later that never ends doesn't move the check.
    const leaving = [
      ...healed,
      memberEvent('memberLeaving')(500, 'n1', 'n2'),
      ...partition(3_000, undefined, 1),
    ];
    expect(check(leaving)).toEqual([table('n1', 'crowd#9, n1#1')]);
  });

  it('checks at the end of a run that ended before its time to recover was up', () => {
    const leaving = [...healed, memberEvent('memberLeaving')(500, 'n1', 'n2')];
    const short = history(leaving, { nodes: ['n1', 'n2'] }).concat([journal(1_100, [])]);
    expect(invariants.recovers({ withinMs: 1_000 }).check(short)).toEqual([
      table('n1', 'crowd#9, n1#1', 1_100),
    ]);
    // A run cut short there can't say yet.
    const cut = history(leaving, { nodes: ['n1', 'n2'], untilMs: 1_100 }).concat([
      journal(1_100, []),
    ]);
    expect(invariants.recovers({ withinMs: 1_000 }).check(cut)).toEqual([]);
  });

  describe('shards', () => {
    const owner = (shard: number): string => desiredOwner(`t/${String(shard)}`, ['n1', 'n2']) ?? '';
    const other = (shard: number): string => (owner(shard) === 'n1' ? 'n2' : 'n1');
    const misplaced = (shard: number): Violation => ({
      invariant: 'recovers',
      message: `at 1,200, shard t/${String(shard)} was on ${other(shard)}, and belongs on ${owner(shard)}`,
      time: 1_200,
      nodes: [holder(other(shard)), owner(shard)],
      entity: `t/${String(shard)}`,
    });

    it('fails a shard off its desired owner, in order of shard', () => {
      expect(check([...healed, acquired(50, owner(0), 0)])).toEqual([]);
      expect(check([...healed, acquired(50, other(1), 1), acquired(60, other(0), 0)])).toEqual([
        misplaced(0),
        misplaced(1),
      ]);
    });

    it('goes by who held each shard at the check, in its ms too', () => {
      expect(check([...healed, acquired(1_201, other(0), 0)])).toEqual([]);
      expect(check([...healed, acquired(1_200, other(0), 0)])).toEqual([misplaced(0)]);
      // Released by its holder, it's held by no one; released by a node that no longer held it,
      // it's still held.
      expect(check([...healed, acquired(300, other(0), 0), released(500, other(0))])).toEqual([]);
      const stale = [
        ...healed,
        acquired(300, owner(0), 0),
        acquired(400, other(0), 0),
        released(500, owner(0)),
      ];
      expect(check(stale)).toEqual([misplaced(0)]);
    });

    it('places a shard among the nodes whose start entries say they host its type', () => {
      // n1 hosts t, n2 doesn't, and the crowd, a client, does (decision 0057).
      const hosting = (hosts: Readonly<Record<string, readonly string[]>>): HistoryEntry[] =>
        healed.map((e) => (e.kind === 'start' ? { ...e, hosts: hosts[e.node] ?? [] } : e));
      const owner0 = desiredOwner('t/0', ['n1', 'crowd']) ?? '';
      const notOwner0 = owner0 === 'n1' ? 'crowd' : 'n1';
      const entries = hosting({ n1: ['t'], n2: ['u'], crowd: ['t'] });
      expect(check([...entries, acquired(50, owner0, 0)])).toEqual([]);
      expect(check([...entries, acquired(50, notOwner0, 0)])).toEqual([
        {
          invariant: 'recovers',
          message: `at 1,200, shard t/0 was on ${notOwner0}, and belongs on ${owner0}`,
          time: 1_200,
          nodes: [holder(notOwner0), owner0],
          entity: 't/0',
        },
      ]);
      // A type only a client hosts belongs on it, and nowhere else.
      const plant = hosting({ n1: [], n2: [], crowd: ['t'] });
      expect(check([...plant, acquired(50, 'crowd', 0)])).toEqual([]);
      expect(check([...plant, acquired(50, 'n1', 0)])).toEqual([
        {
          invariant: 'recovers',
          message: 'at 1,200, shard t/0 was on n1, and belongs on crowd',
          time: 1_200,
          nodes: [holder('n1'), 'crowd'],
          entity: 't/0',
        },
      ]);
    });

    it('leaves out a shard whose holder isn’t running, and names a holder with nowhere to go', () => {
      const gone = [...healed, acquired(300, other(0), 0), stop(500, other(0))];
      expect(check(gone).filter((v) => v.entity !== undefined)).toEqual([]);
      // Only the crowd left running, and it holds a shard: no host to own it.
      const alone = [
        start(0, 'crowd'),
        memberUp(10, 'crowd', 'crowd'),
        ...healed.filter((e) => e.kind === 'fault'),
        acquired(300, 'crowd', 0),
      ];
      expect(check(alone)).toEqual([
        {
          invariant: 'recovers',
          message: 'at 1,200, shard t/0 was on crowd, and belongs on undefined',
          time: 1_200,
          nodes: ['crowd#9'],
          entity: 't/0',
        },
      ]);
    });
  });

  it('fails an operation begun from the check on that didn’t answer, and no other', () => {
    const entries = [
      ...healed,
      ...op({ op: 1, name: 'get', at: 1_199, done: 1_300, outcome: 'failed', error: 'late' }),
      ...op({ op: 2, name: 'get', at: 1_200, done: 1_300, outcome: 'failed', error: 'timed out' }),
      ...op({ op: 3, name: 'get', at: 1_300, done: 1_400, outcome: 'unknown' }),
      ...op({ op: 4, name: 'get', at: 1_300 }),
      ...op({ op: 5, name: 'get', at: 1_300, done: 1_350 }),
    ];
    const failed = (n: number, at: number, until: number, why: string): Violation => ({
      invariant: 'recovers',
      message: `t/x didn't answer get ${String(n)} from crowd, begun at ${ms(at)}, after the faults had healed at 200: ${why}`,
      time: at,
      until,
      nodes: ['crowd'],
      entity: 't/x',
    });
    expect(check(entries)).toEqual([
      failed(2, 1_200, 1_300, 'failed, timed out'),
      failed(3, 1_300, 1_400, 'unknown'),
    ]);
  });

  it('checks its option where it is passed in', () => {
    expect(() => invariants.recovers({ withinMs: 0 })).toThrow(
      /^recovers: withinMs must be a positive integer, got 0$/,
    );
  });
});

describe('failoverWithin at its edges', () => {
  // t/x runs on n2 from 100; n2 is killed at 5,000. With a bound of 1,000, t/x must run elsewhere
  // by 6,000, and an operation asked of it from 5,000 to 5,900 must find it.
  const base = [...everyone(), spawned(100, 'n2')];
  const check = (entries: readonly HistoryEntry[], run: Partial<RunEntry> = {}) =>
    invariants
      .failoverWithin({ withinMs: 1_000 })
      .check(history([...base, ...kill('n2', 5_000), ...entries, journal(9_000, [])], run));
  const missing = (holderName = 'n2#2'): Violation => ({
    invariant: 'failoverWithin',
    message: `t/x, on ${holderName} when it was killed at 5,000, wasn't running anywhere else by 6,000`,
    time: 5_000,
    until: 6_000,
    nodes: [holderName],
    entity: 't/x',
  });
  const unanswered = (from: number, count = 1): Violation => ({
    invariant: 'failoverWithin',
    message: `t/x, on n2#2 when it was killed at 5,000, ran again on n1#1 from ${ms(from)}, and none of the ${String(count)} operations begun on it by 5,900 answered`,
    time: 5_000,
    until: 6_000,
    nodes: ['n2#2', 'n1#1'],
    entity: 't/x',
  });
  const asked = (at: number, entity = 't/x'): HistoryEntry[] =>
    op({ op: at, name: 'get', entity, at });

  it('checks only an entity asked for from the kill until 100 ms before the bound', () => {
    expect(check([])).toEqual([]);
    expect(check(asked(5_600, 't/y'))).toEqual([]);
    expect(check(asked(4_000))).toEqual([]);
    expect(check(asked(5_000))).toEqual([]);
    expect(check(asked(5_001))).toEqual([missing()]);
    expect(check(asked(5_900))).toEqual([missing()]);
    expect(check(asked(5_901))).toEqual([]);
  });

  it('counts only the same entity, on another incarnation, started from the kill to the bound', () => {
    expect(check([...asked(5_600), spawned(5_500, 'n1', 't/y')])).toEqual([missing()]);
    expect(check([...asked(5_600), spawned(4_999, 'n1')])).toEqual([missing()]);
    expect(check([...asked(5_600), spawned(5_001, 'n1')])).toEqual([]);
    expect(check([...asked(5_600), spawned(6_000, 'n1')])).toEqual([]);
    expect(check([...asked(5_600), spawned(6_001, 'n1')])).toEqual([missing()]);
  });

  it('counts an instance started on the dead node in the kill’s own ms as dead, not as failed over', () => {
    const h = history([
      ...everyone(),
      spawned(5_000, 'n2'),
      ...kill('n2', 5_000),
      ...op({ op: 1, name: 'get', at: 5_600, done: 5_650 }),
      journal(9_000, []),
    ]);
    expect(invariants.failoverWithin({ withinMs: 1_000 }).check(h)).toEqual([missing()]);
  });

  it('needs an answer from an operation begun once it was back, by 100 ms before the bound', () => {
    const back = (...ops: Op[]): HistoryEntry[] => [spawned(5_500, 'n1'), ...ops.flatMap(op)];
    const failed = (at: number): Op => ({ op: at, at, done: at + 50, outcome: 'failed' });
    expect(check(back(failed(5_500)))).toEqual([unanswered(5_500)]);
    expect(check(back(failed(5_900)))).toEqual([unanswered(5_500)]);
    // Asked at 5,600 with no answer yet, and a failure begun too late to count.
    expect(check(back({ op: 1, at: 5_600 }, failed(5_901)))).toEqual([]);
    expect(check(back({ op: 1, at: 5_600 }))).toEqual([]);
    expect(check(back(failed(5_600), { op: 2, at: 5_700, done: 5_750 }))).toEqual([]);
    expect(check(back(failed(5_600), failed(5_700)))).toEqual([unanswered(5_500, 2)]);
  });

  it('leaves out a kill with another fault from a bound before it to a bound after', () => {
    const near = (from: number, to?: number): readonly Violation[] =>
      check([...asked(5_600), ...partition(from, to, 1)]);
    expect(near(6_000)).toEqual([]);
    expect(near(6_001)).toEqual([missing()]);
    expect(near(4_500, 4_800)).toEqual([]);
    expect(near(3_000, 4_000)).toEqual([]);
    expect(near(3_000, 3_999)).toEqual([missing()]);
  });

  it('checks a kill whose bound outlasts a full run, and not one a cut run ended before', () => {
    const late = (run: Partial<RunEntry>, end: number): readonly Violation[] =>
      invariants
        .failoverWithin({ withinMs: 1_000 })
        .check(history([...base, ...kill('n2', 5_000), ...asked(5_600), journal(end, [])], run));
    expect(late({}, 5_700)).toEqual([missing()]);
    expect(late({ untilMs: 7_000 }, 7_000)).toEqual([missing()]);
    expect(late({ untilMs: 6_000 }, 6_000)).toEqual([missing()]);
    expect(late({ untilMs: 5_999 }, 5_999)).toEqual([]);
  });

  it('checks its option where it is passed in', () => {
    expect(() => invariants.failoverWithin({ withinMs: -1 })).toThrow(
      /^failoverWithin: withinMs must be a positive integer, got -1$/,
    );
  });
});

describe('pastTheMargin at its edges', () => {
  it('adds up only jumps within one TTL, in whatever order the plan lists them', () => {
    const past = (plan: FaultPlan): boolean =>
      pastTheMargin(
        history([], { leases: { ttlMs: 4_000, renewMs: 1_000, marginMs: 1_000 }, plan }),
      );
    expect(
      past([
        { at: 11_905, jump: 566 },
        { at: 7_905, jump: 991 },
      ]),
    ).toBe(false);
    expect(
      past([
        { at: 7_991, jump: 566 },
        { at: 7_905, jump: 991 },
      ]),
    ).toBe(true);
  });
});

describe('checkInvariants at its edges', () => {
  const found = (invariant: string): Violation => ({ invariant, message: invariant, time: 1 });
  const stub = (name: string, violations: readonly Violation[] = []): Invariant => ({
    name,
    check: () => violations,
  });
  const PAST = history([], { plan: [{ at: 100, jump: 5_000 }] });
  const overlap = found('oneLiveInstance');
  const other = found('recovers');

  it('calls an overlap past the margin expected only while both journal invariants pass', () => {
    const journalInvariants = [stub('acknowledgedWritesKept'), stub('noStaleReads')];
    expect(
      checkInvariants([stub('oneLiveInstance', [overlap, other]), ...journalInvariants], PAST),
    ).toEqual({ violations: [other], expected: [overlap] });
    // Not past the margin.
    expect(
      checkInvariants([stub('oneLiveInstance', [overlap]), ...journalInvariants], history([])),
    ).toEqual({ violations: [overlap], expected: [] });
    // Only one of the two checked.
    expect(
      checkInvariants([stub('oneLiveInstance', [overlap]), stub('acknowledgedWritesKept')], PAST),
    ).toEqual({ violations: [overlap], expected: [] });
    expect(
      checkInvariants([stub('oneLiveInstance', [overlap]), stub('noStaleReads')], PAST),
    ).toEqual({ violations: [overlap], expected: [] });
    // Either of them failing.
    for (const failing of ['acknowledgedWritesKept', 'noStaleReads']) {
      const list = [
        stub('oneLiveInstance', [overlap]),
        stub(
          'acknowledgedWritesKept',
          failing === 'acknowledgedWritesKept' ? [found(failing)] : [],
        ),
        stub('noStaleReads', failing === 'noStaleReads' ? [found(failing)] : []),
      ];
      expect(checkInvariants(list, PAST)).toEqual({
        violations: [overlap, found(failing)],
        expected: [],
      });
    }
  });

  it('sets apart what an invariant marks expected, whatever else the run found', () => {
    // Decision 0050: a stated limit is never among the violations, in a run past the margin or
    // not, and a journal invariant's own expected violation doesn't count as the journal failing.
    const limit: Violation = { ...found('mine'), expected: 'a documented limit' };
    const plain = found('mine');
    for (const h of [history([]), PAST]) {
      expect(checkInvariants([stub('mine', [limit, plain])], h)).toEqual({
        violations: [plain],
        expected: [limit],
      });
    }
    const stated: Violation = { ...found('noStaleReads'), expected: 'stated' };
    expect(
      checkInvariants(
        [
          stub('oneLiveInstance', [overlap]),
          stub('acknowledgedWritesKept'),
          stub('noStaleReads', [stated]),
        ],
        PAST,
      ),
    ).toEqual({ violations: [], expected: [overlap, stated] });
  });
});
