<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/Fours/troupe/main/brand/troupe-logo-dark.svg" />
    <img src="https://raw.githubusercontent.com/Fours/troupe/main/brand/troupe-logo.svg" alt="Troupe" width="240" height="61" />
  </picture>
</h1>

Typed actors for TypeScript, in the spirit of Akka: hierarchies, supervision, `ask`, timers, a testkit that runs on virtual time, and event-sourced persistent actors on an in-memory, SQLite or Postgres journal, cluster sharding across Node processes, with at most one live instance of each entity, and Rehearsal, which tests a whole cluster under faults in one process, a thousand seeded runs at a time.

> **Coding agents:** read [`llms.txt`](llms.txt) first, which is in the package beside this README, at `node_modules/@kylewillett/troupe/llms.txt`. It's short: the model, testing on virtual time, and the pitfalls that this README covers further down, in sections an agent's preview cuts off.

> **Status:** 1.0, so only a major version breaks the API: each entry point's exports, as [0039](docs/decisions/0039-what-1-0-promises.md) lists them. A minor version can add event types, dead-letter reasons and kinds of fault, so keep a `default` in a `switch` over them. See the [changelog](CHANGELOG.md), the [roadmap](docs/roadmap.md), and the specs for milestones [1](docs/milestone-1.md), [2](docs/milestone-2.md), [3](docs/milestone-3.md), [4](docs/milestone-4.md) and [5](docs/milestone-5.md).

**[See it run](https://troupe.kylewillett.com/):** opening night at a box office, a Troupe system running live in your browser with no backend, inspected by Backstage. Crash a show and watch it restart and recover from its journal, take the journal down, and scrub a show's events back through time. Then [festival night](https://troupe.kylewillett.com/cluster/): a dozen shows on three nodes in the page, with buttons that kill, restart and add nodes. Then [Rehearsal](https://troupe.kylewillett.com/rehearsal/): festival night run on seed after seed in your browser under faults, and the bugs it found, each drawn at the moment it broke.

**[How it works](https://troupe.kylewillett.com/how-it-works/):** the design write-up, "How Troupe works", tells the [decision records](docs/decisions/) as one story, from actors as a state and a reducer to the benchmark's numbers, and links every claim to its record.

- **Typed:** each actor has one message type, and refs are checked against it.
- **No runtime dependencies**, and the core runs on any JavaScript runtime, not only Node.
- **Deterministic tests:** time, scheduling and chance are injected, so the testkit replays a run exactly from a seed, and Rehearsal replays a whole cluster's.

## Install

```bash
npm install @kylewillett/troupe
```

It needs Node 22.18 or later, and is ESM only. Each release is published from CI with [npm provenance](https://docs.npmjs.com/generating-provenance-statements), which ties it to the commit and the workflow run that built it ([0024](docs/decisions/0024-publish-from-ci-with-provenance.md)). It's one package with several entry points:

| Entry point | What it has | Runs on |
| --- | --- | --- |
| `@kylewillett/troupe` | actors, systems, supervision, `ask`, timers | any runtime |
| `@kylewillett/troupe/testkit` | virtual time, seeded random, probes | any runtime |
| `@kylewillett/troupe/persistence` | persistent actors, projections, the in-memory backend | any runtime |
| `@kylewillett/troupe/persistence/sqlite` | the SQLite backend, on `node:sqlite` | Node |
| `@kylewillett/troupe/persistence/postgres` | the Postgres backend, on your own `pg` pool | any runtime with a pool |
| `@kylewillett/troupe/backstage` | Backstage, the inspector: its protocol and an in-process source | any runtime |
| `@kylewillett/troupe/backstage/ui` | `mountBackstage`, the inspector's UI in your own page, with React inside | browsers |
| `@kylewillett/troupe/backstage/server` | `serveBackstage`, the inspector's UI over HTTP | Node |
| `@kylewillett/troupe/cluster` | joining a cluster, cluster sharding, the in-memory network and shard store | any runtime |
| `@kylewillett/troupe/cluster/postgres` | the Postgres shard store, on your own `pg` pool | any runtime with a pool |
| `@kylewillett/troupe/cluster/tcp` | `tcpTransport`, nodes in separate processes, on `node:net` | Node |
| `@kylewillett/troupe/rehearsal` | Rehearsal: scenarios, fault plans, invariants, `rehearse` and `replay` | any runtime |

None of them has a runtime dependency.

## Quick start

An actor is a state plus a reducer. `receive` takes the current state and one message, and returns the next state.

```ts
import { actor, createActorSystem, type ActorRef } from '@kylewillett/troupe';

type CounterMsg = { type: 'inc'; by: number } | { type: 'get'; replyTo: ActorRef<number> };

const counter = actor<CounterMsg, number>({
  initial: 0,
  receive(count, msg) {
    switch (msg.type) {
      case 'inc':
        return count + msg.by;
      case 'get':
        msg.replyTo.tell(count);
        return count;
    }
  },
});

const system = createActorSystem();
const ref = system.spawn(counter, 'counter');
ref.tell({ type: 'inc', by: 2 });
console.log(await ref.ask<number>((replyTo) => ({ type: 'get', replyTo }))); // 2
await system.terminate();
```

## Defining actors

`actor({ initial, receive, onSignal })` returns a definition, which you can spawn as many times as you like.

- **`initial`** is the starting state, or a function `(ctx) => state`. It runs when the actor starts and again on every restart, so it's also where an actor spawns its children and starts its timers.
- **`receive(state, msg, ctx)`** returns the next state, either directly or as a promise.
- **`onSignal(state, signal, ctx)`** is optional. It handles `preRestart`, `postStop`, and `terminated` for actors this one watches.

**State is a plain value:** data, not functions or class instances. Refs carry functions, so keep them out of state too: a parent finds its children with `ctx.child(name)`, an `AnyRef` it gives the child's protocol: `ctx.child('till-1') as ActorRef<TillMsg> | undefined`. Persistent actors snapshot state, and the milestone 3 inspector displays it, so this rule matters.

Protocols are discriminated unions, and TypeScript checks that `receive` handles every case. There's no "unhandled message".

An actor runs **one message at a time**. If `receive` returns a promise, the actor's next message waits until the promise settles, while other actors carry on.

## `tell` and `ask`

- **`ref.tell(msg)`** sends a message and returns at once. It never throws. A message that can't be delivered, because the actor has stopped or its bounded mailbox is full, becomes a dead letter on the event stream.
- **`ref.ask(build, { timeoutMs })`** sends a request and returns a promise of the reply. `build` gets a temporary `replyTo` ref and returns the message to send. Write the reply type, as in `ask<number>(...)`, because TypeScript can't infer it from the protocol. If no reply comes within `timeoutMs` (default 5,000), the promise rejects with `AskTimeoutError`. Asking a stopped actor times out too, rather than failing fast, so that local refs behave like remote ones will.

Messages from one sender to one receiver arrive in the order they were sent.

## The hierarchy

Actors spawned with `system.spawn` live under `/user`. An actor's children live under its path, as in `/user/box-office/hamlet`.

```ts
const parent = actor<never, null>({
  initial: (ctx) => {
    const child = ctx.spawn(counter, 'counter');
    ctx.watch(child);
    return null;
  },
  receive: (state) => state,
  onSignal(state, signal, ctx) {
    if (signal.type === 'terminated') ctx.log.info('child stopped', { child: signal.ref.path });
    return state;
  },
});
```

- **`ctx.stop()`** stops the actor itself, and `ctx.stop(child)` stops one of its children. Stopping recurses: an actor stops its children first, waits for them, runs `postStop`, and then terminates.
- **`ctx.watch(ref)`** delivers a `terminated` signal when that actor stops. It works on any actor, not only children. If the actor stopped because it failed, the signal carries the `failure`.
- **`system.terminate()`** stops everything, and resolves once the last actor has stopped.

## Supervision

When an actor fails, its parent's strategy decides what happens. A failure is a throw or a rejected promise in `initial`, `receive`, `onSignal` or a `pipeToSelf` mapper. The parent chooses the strategy when it spawns the child:

```ts
import { supervise } from '@kylewillett/troupe';

ctx.spawn(show, 'hamlet', {
  supervision: supervise.restartWithBackoff({ minMs: 200, maxMs: 5_000 }),
});
```

| Strategy | What happens |
| --- | --- |
| `supervise.stop()` (the default) | The actor stops, and watchers get `terminated` with the `failure`. |
| `supervise.resume()` | The actor keeps its state, drops the message that failed, and carries on. |
| `supervise.restart({ maxRestarts, withinMs })` | It runs `preRestart`, stops its children and timers, and runs `initial` again. The mailbox and the ref carry over. Too many failures within the window stop it instead. |
| `supervise.restartWithBackoff({ minMs, maxMs, randomFactor, resetAfterMs, minDelayFor })` | A restart that first waits `minMs`, doubling each time up to `maxMs`, with random jitter. Messages queue up while it waits. |

When a failure says how long to wait, such as a 429 with a `retry-after`, give the backoff a **`minDelayFor`**. It's called with each failure, as it was thrown, and returns the fewest ms to wait, or `undefined`. The restart waits for that or for the backoff, whichever is longer, with jitter on top. A minimum isn't capped by `maxMs`, since the server knows better, and doesn't count as extra backoff steps ([0041](docs/decisions/0041-a-failure-can-raise-its-backoff-delay.md)):

```ts
supervise.restartWithBackoff({
  minMs: 1_000,
  maxMs: 60_000,
  minDelayFor: (failure) =>
    failure instanceof Error && failure.cause instanceof ModelError
      ? failure.cause.retryAfterMs // a 5 s retry-after waits 5 to 6 s, not 1 s
      : undefined,
});
```

A restart is a new incarnation: its state starts from `initial`, and whatever the old one held is gone, unless it's a [persistent actor](#persistent-actors), which recovers its state from its journal. Every failure publishes a `failed` event and logs at `error`.

## Timers and `pipeToSelf`

```ts
type SessionMsg =
  | { type: 'touch' }
  | { type: 'idle' }
  | { type: 'load'; id: string }
  | { type: 'loaded'; result: Result<string> };

const session = actor<SessionMsg, { lastLoaded?: string }>({
  initial: (ctx) => {
    ctx.timers.startSingle('idle', { type: 'idle' }, 60_000);
    return {};
  },
  receive(state, msg, ctx) {
    switch (msg.type) {
      case 'touch':
        ctx.timers.startSingle('idle', { type: 'idle' }, 60_000); // replaces the old timer
        return state;
      case 'idle':
        ctx.stop();
        return state;
      case 'load':
        ctx.pipeToSelf(fetchProfile(msg.id), (result) => ({ type: 'loaded', result }));
        return state;
      case 'loaded':
        return msg.result.ok ? { lastLoaded: msg.result.value } : state;
    }
  },
});
```

- **Timers** are keyed. `startSingle` and `startPeriodic` replace any timer with the same key, and `cancel(key)` stops one. Once a timer is cancelled or replaced, its message is never received, even if it's already in the mailbox. Every timer is cancelled when the actor stops or restarts.
- **`ctx.pipeToSelf(promise, map)`** waits for a promise without blocking the mailbox. When the promise settles, the actor gets `map(result)` as a message, where `result` is `{ ok: true, value }` or `{ ok: false, error }`. The mapper runs inside the actor, so a throw there goes to supervision.
- **`ctx.pipeToSelf(promise, map, { signal })`** also ends the pipe when `signal` aborts: the actor gets `map({ ok: false, error: signal.reason })` at once, and whatever the promise does afterwards is ignored. Use it for work that one of the actor's own timers, or its `postStop`, cancels, such as a call with a timeout. A promise that ignores its signal then can't hold the actor up ([0038](docs/decisions/0038-a-pipe-with-a-signal-ends-on-the-scheduler.md)).

## The testkit

`@kylewillett/troupe/testkit` runs a system on virtual time, with a seeded random. Tests run instantly, and the same seed gives the same run.

```ts
import { createTestKit } from '@kylewillett/troupe/testkit';

const kit = createTestKit({ seed: 1 });
const probe = kit.probe<number>('replies');
const ref = kit.system.spawn(counter, 'counter');

ref.tell({ type: 'inc', by: 2 });
ref.tell({ type: 'get', replyTo: probe.ref });
await kit.settle();
probe.expectMessage(2);

await kit.advance(60_000); // fires every timer due in the next minute, in order
await kit.shutdown();
```

- **`kit.settle()`** runs everything that can happen without time passing: queued messages, due timers, and async `receive` work. It throws `SettleTimeoutError` if an actor stays busy, for example awaiting a promise that never settles. It gives up after 1,000 event-loop ticks, and each async hop takes one, so a long run of async steps reaches the cap too. The error says which it was: settle again, or raise `createTestKit({ settleTicks })`, for a run that's still making progress ([0056](docs/decisions/0056-settle-says-whether-it-was-making-progress.md)). A pipe with a signal isn't waited for, since the signal ends it, so `advance` can let time pass until the actor's timer aborts it. It gets one event-loop turn, so a promise that has already settled still arrives.
- **`kit.advance(ms)`** moves virtual time forward. It fires timers in order, and settles at each due time.
- **Probes** are refs that record what they're sent. Their assertions are synchronous: `expectMessage(value | predicate)`, `expectNoMessage()`, `messages()`, and `watch(ref)` then `expectTerminated(ref)`. Settle or advance first, then assert.
- **`kit.events`** and **`kit.logs`** record everything the system published and logged. `SystemEvent` narrows by `type`, so `kit.events.filter((e): e is Extract<SystemEvent, { type: 'restarted' }> => e.type === 'restarted')` needs no cast.
- **A kit per test.** Make one in `beforeEach` and shut it down in `afterEach`: probe names are unique per kit, and a kit can't be used after `shutdown`.
- **An ask from a test** resolves only once the kit runs: `const reply = ref.ask(...)`, then `await kit.settle()`, then `await reply`. Awaiting it first waits forever, since nothing moves time.
- **Never lower a production setting,** such as a projection's `pollMs`, to make a test faster. Under the kit, `advance` runs any timer at once.

## Persistent actors

`@kylewillett/troupe/persistence` adds event sourcing. A persistent actor doesn't change its state directly. It turns each command into events, the journal stores them, and only then are they applied to the state. On start and on every restart, the actor replays its events to get its state back, so a crash, a restart or a new process loses nothing that was written.

### Defining one

```ts
import { createActorSystem, type ActorRef } from '@kylewillett/troupe';
import { inMemoryPersistence, persistentActor } from '@kylewillett/troupe/persistence';

type Receipt = { ok: true; balance: number } | { ok: false; reason: string };
type AccountCmd =
  | { type: 'deposit'; amount: number; replyTo: ActorRef<Receipt> }
  | { type: 'withdraw'; amount: number; replyTo: ActorRef<Receipt> };
type AccountEvent = { type: 'deposited'; amount: number } | { type: 'withdrawn'; amount: number };

const persistence = inMemoryPersistence();

const account = (id: string) =>
  persistentActor<AccountCmd, AccountEvent, { balance: number }>({
    id: `account-${id}`,
    persistence,
    initial: { balance: 0 },
    onCommand(state, cmd, { persist, reply }) {
      const receipt = (s: { balance: number }): Receipt => ({ ok: true, balance: s.balance });
      switch (cmd.type) {
        case 'deposit':
          return persist({ type: 'deposited', amount: cmd.amount }).thenReply(cmd.replyTo, receipt);
        case 'withdraw':
          if (cmd.amount > state.balance) {
            return reply(cmd.replyTo, { ok: false, reason: 'insufficient funds' });
          }
          return persist({ type: 'withdrawn', amount: cmd.amount }).thenReply(cmd.replyTo, receipt);
      }
    },
    onEvent(state, event) {
      return event.type === 'deposited'
        ? { balance: state.balance + event.amount }
        : { balance: state.balance - event.amount };
    },
  });

const system = createActorSystem();
const alice = system.spawn(account('alice'), 'alice');
await alice.ask<Receipt>((replyTo) => ({ type: 'deposit', amount: 10, replyTo })); // balance 10
```

This runs on real time. In a test, spawn it on a test kit instead, as [The testkit](#the-testkit) does, so recovery, retries and projections run on virtual time with no sleeps.

`persistentActor` returns an ordinary actor definition: spawn, name, watch and supervise it like any other. `id` names its event stream in the journal. Events and states must be JSON values, and are checked before they're written. To check a value yourself first, `jsonProblem(value)` from `@kylewillett/troupe` names where it stops being JSON, such as `$.items[2] is a hole`, and `isJsonValue(value)` says whether it is one.

### Effects

`onCommand` is synchronous and can't change the state. It returns an effect, built from its context:

- **`persist(...events)`** appends the events, applies them with `onEvent`, and then runs the steps chained after it.
- **`reply(to, message)`** persists nothing and replies at once. **`none()`** does nothing.
- **`.thenReply(to, (state) => message)`** replies with the state after the events. **`.thenRun((state) => ...)`** runs a side effect, such as starting a timer. **`.thenStop()`** stops the actor once the events are written.

Steps run in the order you chain them. While a persist is in flight, the actor's mailbox waits, so the next command sees the state the last one left. A rejected append applies nothing: the actor fails, and a restart recovers what the journal really holds. Every successful append publishes a `persisted` event.

### Recovery, snapshots, and why `onEvent` must be pure

When the actor starts or restarts, it reads its stream and folds each event through `onEvent`. Commands sent meanwhile wait in the mailbox. Then `onSignal` gets `recoveryCompleted`, and the system publishes a `recovered` event with the last sequence number.

Because every recovery replays every event, **`onEvent` must be pure**: no I/O, no timers, no replies, no randomness or clock reads, and no throwing for an event it has accepted before. Anything else would happen again on every replay. Side effects belong in `thenRun` and `thenReply`, which run once, after the write. Timers don't survive a restart, so start the ones your state implies in `onSignal` on `recoveryCompleted`.

Long streams make recovery slow. `snapshots: { every: 100 }` saves the state after any persist that crosses a multiple of 100, and recovery starts from the latest snapshot and replays only the events after it. Snapshots are a shortcut, never the source of truth: events are never deleted, and recovery replays everything when it can't use a snapshot. Bump `snapshots.version` whenever the state's shape changes, and recovery ignores the old ones. A snapshot that fails to save or load logs a warning, and the actor carries on.

### Backends

```ts
import { inMemoryPersistence } from '@kylewillett/troupe/persistence';
import { sqlitePersistence } from '@kylewillett/troupe/persistence/sqlite';
import { postgresPersistence } from '@kylewillett/troupe/persistence/postgres';
import pg from 'pg';

const memory = inMemoryPersistence();
const sqlite = sqlitePersistence({ path: 'app.db' }); // or ':memory:'
const postgres = postgresPersistence({ pool: new pg.Pool(), schema: 'troupe' });
await postgres.setup();
```

- **In-memory** runs anywhere, and is what tests use. It forgets everything when the process exits.
- **SQLite** uses Node's built-in `node:sqlite`, so it adds no dependency. It's Node only. On Node 22, `node:sqlite` is experimental, and the first load prints an `ExperimentalWarning`. Node 24 and later don't. Calls are synchronous under the hood, and `close()` closes the file.
- **Postgres** runs on a pool you pass in. Troupe never imports `pg`: anything with `pg`'s `query` and `connect` works. Call **`setup()`** once, on start, to create the tables. It's safe to run every time. Each `schema` is a separate journal, so two apps can share a database. If you manage migrations yourself, the tables' SQL ships as `dist/persistence/postgres/schema.sql`. The SQLite backend ships its own as `dist/node/sqlite/schema.sql`.

Every backend passes the same contract suite, so an actor behaves the same on each one.

### Schemas and upcasters

Events live for as long as your data does, so their shape will change. `events` adds runtime checks and versions:

```ts
import { z } from 'zod';

const Event = z.discriminatedUnion('type', [
  z.object({ type: z.literal('deposited'), amount: z.number().int().positive(), memo: z.string() }),
  z.object({ type: z.literal('withdrawn'), amount: z.number().int().positive(), memo: z.string() }),
]);

persistentActor({
  // ...
  events: {
    schema: Event,
    version: 2,
    // Version 1 events had no memo.
    upcasters: { 1: (event) => ({ ...(event as object), memo: '' }) },
  },
});
```

- Any [Standard Schema](https://standardschema.dev) library works, such as Zod or Valibot, sync or async. The schema checks each event before the append, so a bad event is never written, and again on recovery. A failure is an `EventValidationError` with the schema's issues.
- New events are stored at `version`. On recovery, a stored event runs through one upcaster per version step, from its own version up, and then through the schema. `upcasters[n]` turns a version-n event into a version-(n + 1) one, and they must cover every step from 1 to `version - 1`.
- An event stored at a higher version than the actor knows fails recovery with `EventVersionError`, so old code never misreads new data.

### Tags and projections

`tags(event)` labels events, and a projection follows one tag across every entity, in the order the journal stored them. It's how you build read models, such as a sales report from every show.

```ts
import { supervise } from '@kylewillett/troupe';
import { projection } from '@kylewillett/troupe/persistence';

system.spawn(
  projection({ name: 'deposits', persistence, tag: 'account', handle: (e) => report.record(e) }),
  'deposits',
  { supervision: supervise.restartWithBackoff({ minMs: 200, maxMs: 5_000 }) },
);
```

The projection reads a batch, hands each event to `handle` in turn, and then saves its offset in the backend's offset store. A new projection with the same name starts after the saved offset. When a batch comes back short, it waits `pollMs` before it reads again.

Delivery is **at least once**. If `handle` fails, or the process dies before the offset is saved, the projection restarts from the last saved offset, and that batch runs again. So `handle` must be safe to repeat: make it idempotent, for example by upserting keyed on the event's `persistenceId` and `seq`, or by recording the last `offset` it applied. `handle` gets the event as it was stored, not upcast or checked, since a tag can span entity types.

### Two writers, and why backoff suits persistent actors

An entity's events must form one stream. If two actors with the same `id` both write, perhaps from two processes on one database, the stream could fork. It can't, because every append says which sequence number it follows, and the journal rejects a stale one with **`JournalConflictError`**. The loser's command is dropped, and the actor fails like any other.

That's where supervision comes in. A restart replays the journal, so the loser catches up on the winner's events and carries on after them. Use **`restartWithBackoff`** for persistent actors. A conflict, or a database that's down, won't clear up in the next microtask, and every restart reads the whole stream again. Backoff spaces out those reads, with jitter so a fleet of entities doesn't retry in step, instead of hammering a journal that's already in trouble.

### Timeouts

Every journal, snapshot and offset call a persistent actor or a projection makes gives up after **`timeoutMs`**, 10,000 by default, on the actor's scheduler, so a database that stops answering can't hold an entity's mailbox for good. An append or a read that takes longer fails the actor with **`PersistenceTimeoutError`**, which says the call (`operation`), the actor's `id` and the `timeoutMs`, and supervision takes it from there. No reply goes out for a write that timed out: it may still have been written, so the outcome is unknown, and the restart recovers from the journal to find out ([0036](docs/decisions/0036-timeouts-are-unknown-outcomes-settled-by-recovery.md)). A snapshot load that times out is skipped, and recovery replays every event. A save that times out is logged.

## Clusters

`@kylewillett/troupe/cluster` spreads entities, such as accounts or shows, across several Node processes. You address an entity by its type and ID from any node, and `tell` or `ask` it as if it were local. Its ref works wherever the entity lives, and keeps working when it moves. If a node dies, its entities start again on the others, recovered from the journal.

### Joining a cluster

Every node needs a transport, the same list of seeds, and the same shard store, which is where shard ownership lives:

```ts
import pg from 'pg';
import { createActorSystem } from '@kylewillett/troupe';
import { joinCluster } from '@kylewillett/troupe/cluster';
import { postgresShardStore } from '@kylewillett/troupe/cluster/postgres';
import { tcpTransport } from '@kylewillett/troupe/cluster/tcp';
import { postgresPersistence } from '@kylewillett/troupe/persistence/postgres';

const secret = process.env.CLUSTER_SECRET;
if (!secret) throw new Error('CLUSTER_SECRET must be set');

const pool = new pg.Pool();
const persistence = postgresPersistence({ pool, schema: 'troupe' });
const shards = postgresShardStore({ pool, schema: 'troupe' });
await persistence.setup(); // both are safe on every start, from every node at once
await shards.setup();

const system = createActorSystem({ name: 'bank' });
const cluster = joinCluster(system, {
  name: 'bank',
  transport: tcpTransport({ port: 2552, host: '10.0.0.1', secret }),
  seeds: ['10.0.0.1:2552', '10.0.0.2:2552', '10.0.0.3:2552'],
  shards,
});
await cluster.whenUp;
```

- **Seeds.** A node joins through any seed that answers. Only the first seed may form a cluster on its own, after `seedTimeoutMs` (5 s) with no other seed answering, so two halves can't each form one at start-up. Give every node the same list.
- **Membership is gossiped, with no leader.** Nodes heartbeat each other every `heartbeatMs` (1 s). One unheard for `unreachableAfterMs` (5 s) is unreachable, and one unreachable for `downAfterMs` (10 s) more is marked down, automatically. That's safe here because being marked down never decides who owns a shard: the lease does ([0028](docs/decisions/0028-membership-is-gossiped-with-automatic-downing.md)). A node that learns it was marked down leaves, and comes back only by restarting.
- **Leaving.** `cluster.leave()`, or `system.terminate()`, hands every shard this node holds to its next owner, after each entity finishes what it's doing, a persist included, then leaves. Call it on SIGTERM.
- `cluster.system` is the system that joined, so a library handed the cluster spawns its own actors on the right node ([0054](docs/decisions/0054-a-cluster-names-its-system.md)).
- `cluster.members()` is this node's view of the members, and the system's event stream has `memberUp`, `memberLeaving`, `memberDown`, `memberRemoved`, `reachability`, `shardAcquired` and `shardReleased`.

For nodes in one process, such as tests or a browser, `inMemoryNetwork({ scheduler })` gives each node a transport and `inMemoryShardStore({ clock: () => scheduler.now() })` a store, and the same code runs on the testkit's virtual time. Give the store the scheduler's clock, or its leases expire in real time, and each node's system its own `random: seededRandom(n)`. The testkit's `settle` and `advance` watch one system, so several nodes on one `ManualScheduler` need a loop of your own, which `ManualScheduler`'s TSDoc has as an example. A cluster's joining and leaving run on that scheduler's timers too, so `whenUp`, `leave()` and `terminate()` resolve only while you advance time.

### Sharding an entity type

```ts
import type { ActorRef } from '@kylewillett/troupe';

// account(id) is the persistent account from "Defining one", on the Postgres persistence above.
const accounts = cluster.sharding.init({ type: 'account', entity: account, shardCount: 64 });

const alice: ActorRef<AccountCmd> = accounts.ref('alice');
await alice.ask<Receipt>((replyTo) => ({ type: 'deposit', amount: 10, replyTo }), { timeoutMs: 5_000 });
```

- An entity's ID is hashed into one of `shardCount` shards, and each shard lives on one node. Every node that calls `init` for a type hosts some of its shards. `host: false` makes a node that only routes, such as a web server. `shardCount` must be the same on every node, and can't change on a running cluster.
- A shard goes to the member with the highest rendezvous hash of the shard and the member, so every node computes the same owner without a coordinator, and a new node takes only the shards it now tops, about one in N ([0030](docs/decisions/0030-shards-are-placed-by-rendezvous-hashing.md)). Shards move by handoff, a few at a time every `rebalanceMs`.
- An entity starts on its first message, and again after it stops. `passivation: { idleMs }` stops idle ones. `remember: true` starts a shard's entities as soon as the shard lands on a node, rather than on their next message.
- When a shard moves, by a rebalance or a graceful leave, each entity finishes what's in its mailbox, a persist included, and stops, and only then does the lease go. Work it has in flight outside its mailbox, such as a child's call or a timer, is cut off. `handoff: { message, waitMs }` tells each entity `message` first, and waits for it to stop itself, for `waitMs` at most (10,000 by default), so it can finish that work before it moves. A lost lease, a downed node or a kill never waits ([0053](docs/decisions/0053-a-handoff-can-wait-for-the-entity.md)).
- `schema` checks every message an entity gets with any Standard Schema library, after it crosses the wire. One that fails is an `invalid` dead letter.
- `supervision` is the type's, as for any child. The default is `supervise.stop()`, and the next message starts the entity again.

### What's guaranteed, and what isn't

- **At most one live instance of each entity.** A shard is owned by whoever holds its lease in the shard store, never by whoever membership thinks is alive. Postgres judges a lease's expiry on its own clock, and the holder gives it up a margin earlier on its own, so no two clocks are compared. A node cut off from Postgres stops its shards before anyone else can start them ([0029](docs/decisions/0029-a-shard-is-owned-by-whoever-holds-its-lease.md)). If a node pauses past its lease and wakes to write once more, the journal's sequence check fails one of the two writes ([0013](docs/decisions/0013-sequence-check-is-the-single-writer-backstop.md)).
- **At most once delivery.** Nothing is retried or acknowledged. A message on a connection that breaks, or sent to a node in the seconds before anyone notices it died, is lost, and an `ask` for it times out. If a request must happen, ask again, and make it safe to repeat ([0026](docs/decisions/0026-remoting-is-at-most-once-behind-a-transport.md)).
- **Order per pair.** Messages from one node to one actor arrive in the order they were sent. While an entity's shard moves, messages already on their way can be reordered, but never delivered twice.
- **Messages are JSON plus refs.** Every message to an entity is encoded, even when the entity is on the same node, so one with a `Map`, a class instance or a function fails on your laptop, not in production when its shard moves. It becomes an `unserializable` dead letter, and a warning names the bad path ([0025](docs/decisions/0025-messages-on-the-wire-are-json-plus-refs.md)). Refs can go anywhere in a message, and arrive as refs.
- **Only the larger side of a split keeps the cluster.** A node that has had members unreachable for `downAfterMs` downs them only if it can reach more than half of the members up or leaving, itself included. Otherwise it downs itself and leaves, and comes back by starting again. At exactly half, the side with the first seed that's a member keeps the cluster. Run nodes under a process manager that restarts them ([0042](docs/decisions/0042-keep-the-majority.md)).
- **Not guaranteed:** exactly-once delivery; availability while Postgres is unreachable, since every shard stops at its lease deadline rather than risk a second copy; encryption between nodes.
- **Not built:** spawning an actor on another node, looking an actor up by path on another node, and cluster singletons. Refs travel in messages, or come from sharding.

### The secret, and the private network

`tcpTransport` frames JSON on `node:net`, with nothing but Node underneath. Before anything else, each side proves it knows `secret` by answering a random challenge with an HMAC, so the secret itself never crosses the wire ([0027](docs/decisions/0027-nodes-talk-tcp-with-a-shared-secret.md)). A node that can't prove it is disconnected.

> **Nothing between nodes is encrypted.** Remoting lets a node tell any actor anything, so keep cluster traffic on a private network that only your nodes can reach, and keep the secret out of source control. `tcpTransport` listens on `127.0.0.1` unless you set `host`. When the address other nodes should dial differs from the one it listens on, as in Docker or behind NAT, set `advertise` to it.

### Failover

With the default leases (`ttlMs` 10,000, renewed every 3,000, given up 2,000 early), a node killed with `kill -9` has its entities back on the others once its leases expire. Over 60 kills of three nodes on TCP and Postgres, 20 on each of Node 22, 24 and 26, an entity on the killed node answered from another node after 10.4 to 11.0 s at the median, and 11.7 s at worst ([0031](docs/decisions/0031-failover-waits-for-the-lease-not-for-downing.md)). A graceful leave is much quicker: the handoff takes milliseconds, and no ask routed to the leaving node is lost. Before it stops, it tells the other nodes it has gone, and sends back whatever reaches it until they've answered, so a message on its way reaches the shard's next home ([0052](docs/decisions/0052-a-leaving-region-says-farewell.md)). Nodes on 1.2.0 or older aren't told: while one is in the cluster, an ask it sends the moment a leave completes can be lost, so ask with a timeout and retry, as across any failover.

Shorter leases fail over faster, at a price: a node that stalls, in a long GC pause or a slow Postgres, for longer than `ttlMs` minus `marginMs` loses every lease it holds. Pass `leases: { ttlMs, renewMs, marginMs }` to `joinCluster`, the same on every node, and keep `unreachableAfterMs` shorter than `ttlMs` minus `renewMs`. Every shard store call gives up after `leases.storeTimeoutMs`, `renewMs` by default. A renewal that times out counts as failed, and the holder still gives its shards up at its own deadline, whether the store answers or not.

Backstage works on a cluster node too. It adds a Cluster panel, with the members as this node sees them and a grid of who holds each shard, and shows the sharding tree above `/user`.

## Rehearsal

`@kylewillett/troupe/rehearsal` tests a whole cluster in one process, on simulated time: its nodes, the network between them, the database, and each node's clock. Each run draws faults from its seed, such as kills, pauses, partitions, slow or hanging disks, and clocks that drift. Then it checks the run's history against invariants. A run that breaks one is shrunk to the smallest set of faults that still breaks it, and replays exactly from one printed line ([0033](docs/decisions/0033-one-simulation-clock-and-a-clock-per-node.md), [0034](docs/decisions/0034-a-run-is-a-seed-and-a-plan.md)). Troupe's own cluster runs a million seeds of it, which is how its hunt found twenty bugs ([0043](docs/decisions/0043-the-hunt-and-fencing.md)). It runs on any runtime, in a test or a script.

### Rehearsing your own entity type

A scenario is the cluster, how each node sets up its entity types, what the clients do, which faults to draw, and what must hold. Here a bank's accounts run on three nodes, and a web node deposits and reads balances:

```ts
import type { ActorRef } from '@kylewillett/troupe';
import { persistentActor, type Persistence } from '@kylewillett/troupe/persistence';
import { invariants, rehearse, scenario, type Invariant } from '@kylewillett/troupe/rehearsal';

type Receipt = { balance: number };
type AccountCmd =
  | { type: 'deposit'; depositId: string; amount: number; replyTo: ActorRef<Receipt> }
  | { type: 'balance'; replyTo: ActorRef<Receipt> };
type Deposited = { type: 'deposited'; depositId: string; amount: number };

const account = (persistence: Persistence) => (id: string) =>
  persistentActor<AccountCmd, Deposited, { balance: number }>({
    id: `account-${id}`,
    persistence,
    initial: { balance: 0 },
    onCommand(state, cmd, { persist, reply }) {
      if (cmd.type === 'balance') return reply(cmd.replyTo, { balance: state.balance });
      const { depositId, amount } = cmd;
      return persist({ type: 'deposited', depositId, amount }).thenReply(cmd.replyTo, (s) => s);
    },
    onEvent: (state, event) => ({ balance: state.balance + event.amount }),
  });

// An invariant of your own: a function of the run's history. It skips entries it doesn't use,
// since a later version can add kinds of entry.
const depositsShow: Invariant = {
  name: 'depositsShow',
  check(history) {
    const amounts = new Map<number, number>();
    const found = [];
    for (const e of history) {
      if (e.kind === 'send') {
        const msg = e.message as { type?: string; amount?: number };
        if (msg.type === 'deposit' && msg.amount !== undefined) amounts.set(e.op, msg.amount);
      } else if (e.kind === 'complete' && e.outcome === 'ok') {
        const amount = amounts.get(e.op);
        const balance = (e.reply as { balance?: number } | undefined)?.balance ?? 0;
        if (amount !== undefined && balance < amount) {
          const message = `deposit ${String(e.op)} of ${String(amount)} answered a balance of ${String(balance)}`;
          found.push({ invariant: 'depositsShow', message, time: e.time });
        }
      }
    }
    return found;
  },
};

const ACCOUNTS = ['alice', 'bob', 'carol'];
const balanceOf = (reply: unknown) => (reply as { balance?: number } | null)?.balance;

const bank = scenario({
  nodes: ['node-1', 'node-2', 'node-3'],
  clients: ['web'], // routes and runs the workload, and hosts no shard
  durationMs: 60_000,
  // Runs on every incarnation of every node, against the run's simulated database.
  setup: ({ cluster, db, client }) =>
    cluster.sharding.init({ type: 'account', entity: account(db.persistence()), host: !client }),
  // Each client's operations, drawn from its own stream, so they repeat from the seed.
  workload: ({ client, now, chance, entity, op }) => {
    const to = entity<AccountCmd>('account', chance.pick(ACCOUNTS));
    if (chance.next() < 0.5) {
      const depositId = `${client}@${String(now)}`;
      const amount = chance.int(1, 100);
      op('deposit', to, (ref) =>
        ref.ask<Receipt>((replyTo) => ({ type: 'deposit', depositId, amount, replyTo }), {
          timeoutMs: 3_000,
        }),
      );
    } else {
      op('balance', to, (ref) =>
        ref.ask<Receipt>((replyTo) => ({ type: 'balance', replyTo }), { timeoutMs: 3_000 }),
      );
    }
  },
  faults: { nodes: true, clocks: true, network: 'contract', disks: true },
  invariants: [
    invariants.oneLiveInstance(),
    invariants.acknowledgedWritesKept({
      write: 'deposit',
      kept: (write, journal) =>
        journal.some(
          (e) =>
            e.persistenceId === `account-${write.entity.id}` &&
            (e.event as Deposited).depositId === (write.messages[0] as { depositId?: string }).depositId,
        ),
    }),
    invariants.noStaleReads({ read: 'balance', write: 'deposit', position: balanceOf }),
    invariants.recovers({ withinMs: 20_000 }),
    depositsShow,
  ],
});

const report = await rehearse(bank, { seeds: { from: 1, count: 20 } });
for (const failure of report.failures) {
  console.log(`seed ${String(failure.seed)}: ${failure.invariant}`);
  console.log(`  replay: ${failure.replay}`);
}
console.log(`${String(report.seeds)} seeds, ${String(report.failures.length)} failed`);
```

- **`setup`** runs on every incarnation of every node, with its `cluster`, its `system` and the run's simulated `db`. It registers the entity types and returns them, as your own nodes would. Each restart after a kill is a new incarnation, with its own clock. A client hosts whatever its setup registers with `host: true`, hence `host: !client` here.
- **`workload`** runs on each client, every 50 to 250 ms by default. `op` starts an operation that the history records: when it began, every message it sent, and how it ended, `ok` with its reply, `failed`, or `unknown` when its ask timed out. Draw only from `chance`, so the workload repeats from the seed.
- **`faults`** picks what each seed's plan draws: `nodes` (kills, pauses, graceful leaves, and joins of `spares`), `clocks` (drift, and the database's clock jumping), `network`, and `disks` (slow spells, hangs, errors, lost replies, and a node cut off from the database). `only` lists kinds instead, and `perMinute`, `concurrent` and `lastingMs` set how many and how long.
- **The network's two modes** ([0035](docs/decisions/0035-safety-under-any-network-ordering-under-the-contract.md)). `contract`, which `network: true` means too, fails only as a real network does: partitions, resets, delay, and reordering across connections. `chaos` also loses, repeats and reorders single messages within a connection, which the `Transport` contract rules out. Safety must hold either way. `atMostOnce` and `orderPerPair` are checked only in contract mode.
- **The built-in invariants:**
  - `oneLiveInstance`: never two live instances of an entity;
  - `acknowledgedWritesKept`: every write that answered `ok` is in the journal at the end, with no gaps in any stream;
  - `noStaleReads`: a read never shows a position older than a write that answered before the read began;
  - `atMostOnce` and `orderPerPair`;
  - `recovers`: once the faults end, the members agree, every shard is on its owner, and every operation answers;
  - `failoverWithin`: a killed node's entities answer again elsewhere within a bound.
- **`rehearse`** runs seeds one after another, and shrinks each failure, for the first invariant in the `invariants` list that its run violated: list yours first to get its replay line. `report.failing` counts the seeds each invariant failed. `ignore` counts an invariant without failing on it, `maxFailures` stops early, and `determinismEvery` runs every nth seed twice to check the two histories match. `bank.run({ seed })` runs one seed and gives you its `history`, `violations` and `plan`, and `bank.plan(seed)` the plan alone.
- **Versions.** A replay line carries the Troupe version that printed it, and a seed's run is promised only within one version ([0039](docs/decisions/0039-what-1-0-promises.md)). A library built on Rehearsal gives its scenario its own `version` too, and the line records both, so `replay` names them when a line from another version doesn't reproduce ([0055](docs/decisions/0055-a-scenario-can-give-its-own-version.md)).
- **Past the lease's margin.** A run whose clocks drift or jump more than `marginMs` covers can show two live instances, which the lease can't promise against ([0029](docs/decisions/0029-a-shard-is-owned-by-whoever-holds-its-lease.md)). If the journal held, that's reported in `run.expected`, apart from the violations.

### Writing an invariant

An invariant is a `name` and a `check(history)` that returns what it found wrong, as above. The history is plain JSON, in simulation time, and it's the only thing an invariant sees, never the live system. It has these kinds of entry:

- `run`, first, with the seed and the plan;
- `start` and `stop` for node incarnations;
- `event` for each node's system events;
- `fault` as each one begins and ends;
- `invoke`, `send` and `complete` for each operation;
- `db` for each journal append and lease call;
- `note` for each entry your own code added, as [Faults of your own](#faults-of-your-own) says;
- `journal`, last, with every event stored.

Operations overlap, so their replies can arrive in either order. Compare an answer only with operations that completed before this one was invoked, never with everything that completed before its reply, or the invariant raises false alarms: `Invariant.check`'s TSDoc has an example. And give `acknowledgedWritesKept` a `kept` that finds the write's own event, by an id it sent, never one that sums the stream, which passes a lost write that later ones make up for.

A violation has the `invariant`'s name, a `message` and a `time`. It can also have `until`, for something that lasted, the `nodes` involved and the `entity`. Give `modes: ['contract']` to an invariant that rests on the transport's contract. A later version can add kinds of entry and fields to one ([0039](docs/decisions/0039-what-1-0-promises.md)), so skip what you don't use, as `depositsShow` does.

### Replaying a failure

Each failure in the report has the seed that failed and its shrunk plan, with faults removed, shortened and moved later until no smaller plan still fails. It also has `replay`, one line that holds the seed, the network mode, the plan and where the run can end:

```ts
import { replay } from '@kylewillett/troupe/rehearsal';

const [failure] = report.failures;
if (failure) {
  const run = await bank.run({ replay: failure.replay }); // the shrunk run, with its history
  console.log(run.plan, run.violations);
  const again = await replay(bank, failure.replay);
  console.log(again.message); // "reproduced: depositsShow: ..."
}
```

A run is a pure function of its seed and plan, so the line gives the same history byte for byte, as long as the scenario reads time only from its context, draws chance only from `chance`, and waits on nothing outside the simulation. `replay` checks the run finds the violation again, and says why if it doesn't. An actor that waits on real I/O, such as a `fetch`, stalls the run: `run` throws a `StallError` that names the busy actors, and `rehearse` counts it as a violation called `stall`. A line carries the version that recorded it, and is promised only on that version, since a fix to the cluster can change what a seed's run does ([0039](docs/decisions/0039-what-1-0-promises.md)).

### Faults of your own

Rehearsal's faults are on what Troupe simulates. Your actors may call something else, such as a payment provider or an HTTP API, that fails in ways of its own: a rate limit, an outage, a call that hangs. Declare those kinds in `faults.own`, and seeds draw them into the plan beside Rehearsal's, so a failure shrinks to the one that caused it and its replay line carries it ([0049](docs/decisions/0049-a-scenario-can-declare-faults-and-history-entries-of-its-own.md)):

- **Declaring a kind.** `faults: { own: { providerDown: { nodes, weight, lastingMs, draw } } }`. Every option is optional. `nodes` is where it can land, by default every host. `weight` is how many times as often as one built-in kind it's drawn, by default 1. `lastingMs` is the range of its length, by default the scenario's. `draw(chance)` gives a JSON payload from the plan stream, such as `{ status: chance.pick([429, 503]) }`. Own kinds are drawn whenever they're declared, and `only` names built-in kinds alone.
- **In a plan,** one is `{ at, own: 'providerDown', node, ms, data }`, plain JSON like any other fault.
- **Carrying it out is your code's part.** Wrap what your actors call, in `setup`, so it fails while a fault is under way: `faults.active()` lists the own faults under way on the node now, and `faults.on((fault, phase) => ...)` hears each `begin` and `end`, on the node's clock, so a paused node hears it when it wakes. A fault outlives a kill, as a provider's outage would, so a restarted node finds it in `active()`.
- **Notes.** `note(name, data)`, also from `setup`'s context, adds `{ kind: 'note', time, node, inc, name, data }` to the history, for invariants to read what happened outside the journal, such as each call to the provider and how it ended.
- **The node's clock.** `scheduler`, also from `setup`'s context, is the incarnation's clock, the one its actors' timers run on. Give it to a stand-in that takes time to answer, or to a store that reads the time, so it drifts and pauses with the node and dies with it ([0050](docs/decisions/0050-setup-gets-its-clock-and-an-invariant-can-expect-a-violation.md)).
- **Expected violations.** An invariant can mark a violation `expected`, with why: something your system documents it doesn't promise, such as a call that gives up once its retries run out. The run reports it in `run.expected`, apart from its violations, and it fails no seed ([0050](docs/decisions/0050-setup-gets-its-clock-and-an-invariant-can-expect-a-violation.md)).
- **One node is enough.** With a single host, node faults land on it, and every kill is a restart of the whole system.

### A world beside the nodes

Some of what your system acts on must outlive every fault to the nodes: a railway's trains and signals, a fleet of devices, a ledger at a bank. Build it in **`world`**, once per run, before any node starts ([0057](docs/decisions/0057-a-scenario-has-a-world-beside-its-nodes.md)):

- **`world: (ctx) => W`** gets `scheduler`, simulation time, which never drifts or pauses, `chance`, a stream of its own from the seed, `note(name, data)`, which adds `{ kind: 'worldNote', time, name, data }` to the history, and `faults`, the faults of your own that land on it. Nothing else reaches it, so it steps on through every kill, pause and partition. A world timer or listener that throws fails the run, since the world is your test, not the system under test.
- **Every incarnation's `setup` gets it** as `world`, the same value after every restart, typed from what `world` returns. Unhook what setup adds to it in **`onEnd(listener)`**, called once as the incarnation is killed or exits, so the world never calls a dead process. A listener on the world runs on simulation time, even while the node is paused, so wrap what should run as the node would in `ctx.scheduler.runSoon`.
- **Faults on the world.** Declare an own kind with `world: true` in place of `nodes`. In a plan it's `{ at, world: 'radioFade', ms, data }`, and `ctx.faults.active()` and `ctx.faults.on(...)` in the world hear it.
- **A client can host.** A client hosts the entity types its setup registers with `host: true`. No kill, pause, leave or drift lands on a client, while partitions and resets cut it off, so the member that fronts the world, such as a railway's lineside, is a client that hosts its types and runs no workload: `if (client !== 'crowd') return` in `workload`. Each `start` entry records the types it `hosts`, and `recovers` places each shard among the nodes that host its type.

### What Rehearsal doesn't simulate

- **TCP and Postgres themselves.** The simulated network implements `Transport`, and the simulated database is the in-memory journal and shard store behind latencies and faults. Both pass the same contract suites as the real backends, which is what Rehearsal's fidelity rests on. The multi-process tests, the Docker smoke test and the Postgres suite test the real ones.
- **Your actors' own I/O.** Nothing outside the cluster's transport, journal and shard store runs on simulated time. A `fetch` or a real timer in an actor stalls the run. Stand in for what they call with code on the node, and fault it with [faults of your own](#faults-of-your-own).
- **Real time and real load.** A run is minutes of simulated time in well under a second, so it finds orderings, not slowness or memory leaks. The benchmark measures those.
- **Full linearizability.** `noStaleReads` checks that reads never go backwards past an acknowledged write. It isn't a Knossos-style checker of every history.

## Pitfalls

- **Don't await an `ask` inside `receive` to an actor that might ask you back.** An async `receive` holds the mailbox until it settles. If the other actor asks this one in turn, neither can answer until the ask times out. Use `pipeToSelf` for requests between actors: the mailbox stays open while the reply is on its way. Under the testkit, a piped ask also runs entirely on virtual time ([0010](docs/decisions/0010-piped-asks-stay-on-the-scheduler.md)). An awaited ask that can only time out makes `settle` throw. And a rejected awaited ask is a throw in `receive`, which the default supervision answers by stopping the actor for good. A piped one arrives as `{ ok: false, error }`, a message like any other.
- **Keep refs, `Map`, `Set` and class instances out of state.** State is what JSON can hold. Carry a `replyTo` through the messages instead, and find children with `ctx.child(name)`, cast to the protocol you spawned them with.
- **Timers keep a Node process alive.** A system with active timers stops Node from exiting until you call `system.terminate()`, which cancels them.

## Backstage

Backstage is an inspector for a running system: the live actor tree with each mailbox's depth, the selected actor's state, messages and failures, and a persistent actor's journal, which you can scrub back through to see its state after any event. It only watches. Nothing in it can send a message or stop an actor ([0021](docs/decisions/0021-backstage-only-watches.md)).

In Node, `serveBackstage` serves it on localhost:

```ts
import { serveBackstage } from '@kylewillett/troupe/backstage/server';

const backstage = await serveBackstage(system); // { port: 7070, host: '127.0.0.1' } by default
console.log(`Backstage: ${backstage.url}`);
// ...
await backstage.close();
```

Open the URL in a browser. The UI ships in the package, so it needs nothing else and works offline. `port: 0` picks a free port. It streams the system with server-sent events, and reconnects by itself if the process restarts ([0023](docs/decisions/0023-backstage-server-uses-sse.md)).

> **Backstage shows every message and every state.** Keep it on a loopback address, as it is by default. Binding `host` to anything else shows them to whoever can reach that address. On loopback, it refuses requests whose `Host` header isn't a name for the address it serves, which stops other sites in your browser from reaching it through DNS rebinding, and it sends no CORS headers.

`npm run example:backstage` builds the package and runs [examples/backstage](examples/backstage): the demo's opening night on real time and SQLite, with Backstage on <http://127.0.0.1:7070/>. Ten seconds in, `hamlet` gets a bad request, so there's a crash and a restart to look at.

In a page of your own, beside your own views, `mountBackstage` draws it in an element you give it, on a system in the page or on anything else that speaks its protocol:

```ts
import { backstage } from '@kylewillett/troupe/backstage';
import { mountBackstage } from '@kylewillett/troupe/backstage/ui';

const ui = mountBackstage(document.getElementById('inspector')!, {
  client: backstage(system),
  selected: undefined,
  onSelect: (path) => ui.update({ selected: path }),
  explain: { tree: 'The box office and its shows.' },
});
ui.update({ client: backstage(restartedSystem) }); // a new system: Backstage starts over
ui.unmount();
```

The selection is the page's: picking an actor calls `onSelect`, and it's selected once you pass it back as `selected`, so your own views can select it too. `explain` adds your words to each panel's. React is inside this entry point, so your page needs none, whatever it's built with, and the package still has no dependencies. Nothing else in the package loads it ([0045](docs/decisions/0045-backstage-embeds-with-a-mount-function-and-react-inside.md)).

### A busy system

Backstage shows a busy system at the rate a person can read it ([0058](docs/decisions/0058-backstage-draws-a-busy-system-at-a-readable-rate.md)). The tree draws every animation frame, so you see messages move. The selected actor's details and timeline redraw at most four times a second while it changes, and its recent messages are each batch's last few, with a row for how many were left out between them. Totals stay exact.

If your system runs somewhere else, such as a Web Worker, and you carry its frames to the page yourself, send them in batches through **`coalesceFrames()`**, one coalescer per connection. A busy actor's messages are then its last few of each batch and its deepest, whole, with an `omitted` frame counting the rest, which cuts what crosses by about ten times. A batch with no more than three messages for any actor goes through unchanged. `serveBackstage` already does this.

```ts
import { coalesceFrames, type Frame } from '@kylewillett/troupe/backstage';

const coalesce = coalesceFrames(); // { messagesPerActor: 3 } by default
let batch: Frame[] = [];
source.connect((frame) => batch.push(frame));
setInterval(() => {
  if (batch.length > 0) postMessage(coalesce(batch));
  batch = [];
}, 16);
```

## The box office example

`npm run example` builds the package and runs [examples/box-office](examples/box-office) on real time, on a SQLite file at `.troupe/box-office.db`, which it deletes at the start of each run so the story repeats. A box office actor spawns one show per production, and each show is a persistent actor whose events are `held`, `confirmed` and `released`. Customers hold seats with `ask`, and holds expire on a timer unless they're confirmed.

A malformed request crashes `hamlet`, which restarts with backoff and recovers its holds from the journal, so Carol's confirm still succeeds. Then the system terminates, a new one opens the same file, and every show comes back with its sales.

One thing doesn't come back exactly: a recovered hold gets a fresh timer for the full hold time, because holds don't remember how long they had left. Durable timers are a later idea. [test/examples/box-office.test.ts](test/examples/box-office.test.ts) runs the same story under the testkit, with two systems sharing one in-memory backend.

## Festival night in Docker

Three nodes, a crowd and Postgres, from this repository's `examples/cluster/`, in Docker Compose. Each show is an entity, and the crowd, a node that hosts nothing, buys seats at a dozen shows over and over. You need Docker and Node 22.18 or later.

```bash
npm ci
npm run cluster:up
```

It builds the package into an image, starts everything, and follows the log in plain words: who's up, which node has which shows, and what happens when something goes wrong. Each node serves Backstage on its own port, so open <http://127.0.0.1:7071/> for node-1, 7072 and 7073 for the others, and 7074 for the crowd, whose shard grid is its routing table.

In another terminal, kill a node:

```bash
docker compose -f docker-compose.cluster.yml kill node-2
```

node-2's shows stop answering, and the crowd's asks to them time out for about ten seconds, until their leases run out. Then they answer from node-1 and node-3, with every sale they had confirmed:

```text
  17.6s  the-tempest didn't answer in time. The crowd keeps asking.
  20.0s  node-2 stopped answering heartbeats. Its shows can't be reached.
  25.1s  the-tempest answers again, now from node-3, 9.8 s after its last sale on node-2. It picked up at sale 85, so its 82 confirmed sales survived.
```

Start it again, and shows move back to it, a few at a time:

```bash
docker compose -f docker-compose.cluster.yml start node-2
```

Stop one gracefully, and it hands its shows off before it exits, with no ask lost:

```bash
docker compose -f docker-compose.cluster.yml stop node-3
```

`npm run cluster:down` removes it all. The log is JSON lines underneath: `docker compose -f docker-compose.cluster.yml logs crowd` shows them as written. The nodes share a demo secret, which you can change with `CLUSTER_SECRET` in a `.env` file. `npm run cluster:smoke` runs the same story as a check, and CI runs it on every push.

## Development

```bash
npm install
npm run lint && npm run typecheck && npm test && npm run build
```

The Postgres tests need a database. `npm run postgres:up` starts one on port 5440 with Docker, or you can point `TROUPE_POSTGRES_URL` at your own.

```bash
npm run postgres:up
npm run test:integration && npm run coverage
npm run test:cluster   # real node processes on TCP and that Postgres, killed and restarted
npm run postgres:down
```

Design decisions are recorded in [docs/decisions](docs/decisions/README.md).

## License

MIT
