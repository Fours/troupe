# Troupe: roadmap

Troupe is an actor framework for TypeScript, in the spirit of Akka. It has typed actors with supervision, event-sourced persistent actors for aggregates and entities, and later a distributed version with cluster sharding. It's a learning project and a portfolio piece, so each milestone should end in something a reviewer can run and see.

Each milestone gets a full spec in `docs/milestone-N.md` when it starts. This page is the plan those specs are written from, so it describes outcomes and scope, not detailed design.

## Why it exists

The space is crowded, so Troupe aims to stand out rather than win on features. As of mid-2026:

| Project | What it is | Why Troupe is different |
| --- | --- | --- |
| Nact | Akka-inspired Node actors with persistence and a Postgres journal | Mostly dormant for years |
| Comedy | Node actors that can spread across processes and hosts | Dormant |
| `@effect/cluster` | Sharding, entities and durable workflows on Effect | You have to adopt Effect across the whole codebase |
| XState v5 | Actors built around statecharts, mostly for front ends | No cluster or event-sourced persistence |
| Dapr actors (JS SDK) | Virtual actors through a sidecar | Needs the Dapr runtime |
| Cloudflare Durable Objects, Rivet Actors | One live instance per ID, with storage | Tied to a platform, or an actor model of a different shape |
| Restate, Temporal | Durable execution | A different model aimed at the same "reliable stateful entity" problem |
| Emmett | Event sourcing for Node with the decider pattern | No actors or runtime |

The angles Troupe leans into:

1. **Akka-style typed actors in plain TypeScript.** async/await, discriminated-union protocols, a small API, no effect system.
2. **Deterministic simulation testing.** A whole simulated cluster in one process, with virtual time, injected faults and seed replay, in the style of FoundationDB and TigerBeetle. JavaScript's single thread makes this easier than it is on the JVM.
3. **A visual inspector.** A live actor tree, mailbox depths, message flow, and each entity's event timeline with time-travel replay.
4. **Self-hostable.** Plain Node and Postgres, on any host.

## Decisions so far

- **Actors are state plus a reducer:** `receive(state, msg, ctx)` returns the next state. State is a plain value, which keeps snapshots, the inspector and replay simple ([0001](decisions/0001-state-and-reducer-actors.md)).
- **The core is runtime-agnostic.** No Node built-ins in the core, so the demo and inspector can run the real framework in a browser. Node-only pieces get their own entry points ([0004](decisions/0004-runtime-agnostic-core.md)).
- **One npm package with subpath exports:** `@kylewillett/troupe`, `/testkit`, and later `/persistence`, `/cluster` and so on ([0005](decisions/0005-one-package-with-subpaths.md)).

## Theme names

These names come from the theatre, for parts of the project:

- **Rehearsal:** the deterministic simulation harness (milestone 5).
- **Backstage:** the visual inspector (milestone 3).
- **Understudy:** a standby or failover for sharded entities (milestone 4, if it's built).
- **Audition:** coding agents trying Troupe from the npm package alone (milestone 6).

## Milestones

| # | Milestone | Shippable? |
| --- | --- | --- |
| 1 | Local typed actors: spawn, tell and ask, a hierarchy, supervision, timers, a testkit with virtual time | Library only |
| 2 | Event-sourced persistent actors: journal interface, SQLite and Postgres journals, snapshots, recovery | Library only |
| 3 | Backstage inspector, a demo app, and a public demo site. First npm release | **Yes: first portfolio point** |
| 4 | Multi-node: serialization, remoting, membership, cluster sharding with Postgres leases | Yes |
| 5 | Rehearsal: deterministic simulation testing with fault injection | Yes |
| 6 | Hardening: the API's shape, mutation testing, and Audition | Yes: a patch or minor release |

Stopping after milestone 3 still leaves a complete project. Milestones 4 and 5 are a bonus, not a requirement.

### 1. Local typed actors

**Outcome:** in one process, you define typed actors, spawn them into a hierarchy, send with `tell`, and request and reply with `ask`. Failed actors are stopped, resumed or restarted by their supervision strategy. Timers deliver messages to their actor. A testkit runs all of it on virtual time.

Scope:

- Actor definitions (state plus reducer), `ActorRef<M>`, `ActorContext<M>`, `createActorSystem()`
- One message at a time per actor, including async `receive`
- Parent and child hierarchy, paths and names, stop that recurses, death watch
- Supervision: stop, resume, restart with limits, restart with backoff
- `ask` with timeouts, keyed timers, `pipeToSelf`
- Dead letters, and a system event stream (the basis for the inspector)
- An injected scheduler for all time and task scheduling, with a manual, virtual-time one in the testkit
- Testkit: `TestProbe`, `settle()`, `advance(ms)`
- An example app and a README

Spec: [milestone-1.md](milestone-1.md).

### 2. Event-sourced persistent actors

**Outcome:** an aggregate such as a bank account or a shopping cart is a persistent actor. Commands are validated and turned into events. The events go to a journal, and the actor's state is rebuilt from them on start. Two writers to one entity can't corrupt its event stream.

Scope:

- `persistentActor({ id, initial, onCommand, onEvent })`, the command, event and state shape. `onCommand` returns effects such as `persist(events)`, `reply`, `none` and `stop`, and `onEvent` is a pure fold.
- A `Journal` interface: append with an expected sequence number (optimistic concurrency), and read from a sequence number.
- Journals: in-memory (in the testkit), SQLite, and Postgres, as optional peer dependencies under `/persistence`. These are the first Node-only entry points.
- Snapshots every N events, and recovery from the latest snapshot plus the events after it.
- Commands are stashed while recovery runs and while a persist is in flight.
- Runtime schemas for events, through the Standard Schema interface so any validation library works. Plan for schema evolution (upcasters), even if only one version ships.
- Tagged events and a minimal projection: read by tag from an offset, with the offset stored. Keep this small, since projections can grow into a project of their own.
- A shared journal contract test suite that every journal runs, like the algorithm contract in rate-limiter.

Out of scope: distributed single-writer guarantees, which are milestone 4. The journal's sequence check is the safety net that catches a second writer until then.

Spec: [milestone-2.md](milestone-2.md).

### 3. Backstage inspector, demo app and demo site

**Outcome:** a visitor opens a web page and watches a running Troupe system. It shows the actor tree, mailboxes filling and draining, a supervisor restarting a crashed child, and an entity's event timeline, which can be scrubbed back through time. No backend is needed, because the core runs in the browser.

Scope:

- An inspector protocol: system events plus state snapshots, streamed from a system to a UI. In the browser it's in-process. For a Node system, it's a small WebSocket server under its own entry point.
- Backstage UI (React and Vite): a live tree, per-actor details (state, mailbox depth, recent messages), the failure and restart history, and a per-entity event timeline with time-travel replay.
- A demo app on top: an event-sourced domain with enough moving parts to be worth watching. Choose the domain when this milestone is specced.
- A message throughput benchmark (ping-pong, fan-out), with the setup recorded, as a performance baseline.
- The first npm release (0.x), published from CI with provenance, as in rate-limiter. Remove `private` from package.json.
- A demo site at `troupe.kylewillett.com`, deployed the portfolio's way (S3, CloudFront, `npm run deploy`), with PostHog.
- A design write-up built from `docs/decisions/`.

Spec: [milestone-3.md](milestone-3.md).

### 4. Multi-node

**Outcome:** several Node processes form a cluster. Entities are addressed by ID from any node, and each one lives on exactly one node at a time. When a node dies, its entities come back on the others, recovered from the journal.

Scope:

- Serialization: message and event codecs from runtime schemas, with refs that serialize as an address plus a path.
- Remoting: a transport between nodes (WebSocket or TCP) and location-transparent `ActorRef`s.
- Membership, starting with a static seed list and heartbeats. SWIM or gossip with phi-accrual failure detection is an optional stretch.
- Cluster sharding: entity ID to shard to node. **Shard ownership is held by Postgres leases** instead of a consensus protocol, and the journal's sequence check stays as the backstop.
- Passivating idle entities, rebalancing when nodes join or leave, and remembering entities.
- A local multi-node setup (Docker Compose) and a kill-a-node demo.
- Stretch goals: a split-brain strategy, and Understudy standbys.

The key invariant: **at most one live instance per entity ID.** Every design choice here is checked against it.

Spec: [milestone-4.md](milestone-4.md).

### 5. Rehearsal: deterministic simulation testing

**Outcome:** a test runs thousands of seeded simulations of a whole cluster in one process: nodes, network, journal and clock. Faults are injected (partitions, crashes, message loss, delay, reordering, slow disks). After each run, invariants are checked, such as one writer per entity and no lost acknowledged events. Any failure replays exactly from its seed.

Scope:

- A simulated network, journal and clock, on the same injected scheduler milestone 1 introduces
- A fault plan, generated from a seed
- An invariant checker and a history recorder
- Seed replay and failure shrinking
- A write-up of the bugs it found

This milestone is why every source of time, randomness and I/O is injected from milestone 1 on.

Spec: [milestone-5.md](milestone-5.md).

### 6. Hardening: the API's shape, mutation testing, and Audition

**Outcome:** what 1.0 promises is checked, not just written down. A committed report of the public API, checked in CI, makes a changed signature a reviewed commit. Mutation testing checks the invariants Rehearsal trusts and the actor core it reaches least. Coding agents with only the npm package try real tasks, and what they get wrong becomes TSDoc examples, warnings and a guide for agents. No new runtime features.

Scope:

- An API report per entry point, checked in CI
- Stryker on the invariants and the actor core
- Rehearsal's most complex functions split up, under a lint limit, drawing the same plans
- Audition: tasks with hidden checks, two rounds, and the fixes between them
- `llms.txt`, on the site and in the package

Spec: [milestone-6.md](milestone-6.md).

## Later ideas (unscheduled)

- A worker-threads dispatcher, for actors that are heavy on CPU
- OpenTelemetry tracing across `tell` and `ask`
- Durable timers and reminders for persistent entities
- Routers and pools
- A browser-to-server transport, so the same actors run on both ends
- **Asked by Steadfast** (its milestone 5's open question 11, raised in its milestone 6, T4): export Rehearsal's readings of a history from `/rehearsal`, `instances` (each entity's live instances) and whether a run went past the lease's margin, as `invariants.ts` computes it, or let `checkInvariants` take a list of invariants that say the journal held. Steadfast's cluster invariants read the same documented history entries in its `src/evals/history.ts` until a release has them. Additive, so a minor version
- **Asked by Steadfast** (its Audition's round one, raised in its milestone 6, T7): a public way to tell which node owns an entity, such as `EntityType.ownerOf(id)`, from the shard's lease. Two of its runs started a handful of runs to test a node leaving, and all of them landed on one node, so the test had nothing to test. Steadfast would expose it for a run, and until then its `shardRuns` TSDoc says to start about 30. Additive, so a minor version.
- **Asked by Signal Box** (its milestone 1's open question 3, raised in its milestone 1, T8): per-run state for a persistent actor, beside its journaled state, that `onCommand` can read and change and that every restart resets. Signal Box's interlocking keeps when it last heard each field object, and whether it has had a full report since it started, in a map its definition closes over, keyed by path and reset on `recoveryCompleted`. A related gap: `onSignal` can't persist, so an actor that must journal its own start, as Signal Box's `started` does, tells itself a message and has to ignore whatever waited in its mailbox during recovery until that message runs. Something like `volatile: { initial }` on `PersistentActorDef`, or letting `recoveryCompleted` return an effect, would cover both. Additive, so a minor version.
- **Asked by Signal Box** (its milestone 4, T1, before its Rehearsal scenario): a scenario's **world**, beside the nodes, for what the system under test acts on and must outlive every fault: Signal Box's plant, the railway itself. A client can't carry it today. A client is a member, so a partition or reset that names it downs it and its next incarnation starts from nothing, and whatever `setup` built dies with the incarnation's timers. Nothing in a scenario runs on simulation time, since `setup`'s `scheduler` is the incarnation's clock (0050). And `recovers` works out each shard's owner among the hosts, so a type only a client hosts is always "on the wrong node". The ask, for Troupe to shape as it sees fit: (1) `world: (ctx) => W` on `ScenarioOptions`, built once per run before any node starts and ended at `untilMs`, never faulted, with a scheduler on simulation time, a chance stream of its own from the seed, and `note` on simulation time, tied to no incarnation; (2) the world in `SetupContext`, on every incarnation of every node, so a member fronts the same world after every restart, and a way for `setup` to know its incarnation has ended, so it can unhook what it added to the world, such as a listener on the world's clock; (3) `faults.own` that can land on the world rather than a node, with the world told as each begins and ends, since a radio or a points motor is the world's, not a member's; (4) clients that may host entity types, which `SetupContext.client`'s docs say they don't, and `recovers` judging each shard's owner among the members that host its type. Signal Box's plant's member would then be a client that hosts `field`, `cab` and `radio` and runs no workload, cut off and restarted by faults while the plant steps on. Its setups are already split for it, in its `src/sim/members.ts`. A third kind of member that hosts types and is never killed would do as well, if Troupe prefers it. Additive, so a minor version. **Built in 1.7.0** ([0057](decisions/0057-a-scenario-has-a-world-beside-its-nodes.md)): `world` on `ScenarioOptions` with a `WorldContext` (`scheduler`, `chance`, `note`, `faults`); `SetupContext.world` and `onEnd`; own kinds with `world: true`, as `{ at, world, ms, data }` in a plan; and clients that host, with `StartEntry.hosts` and `recovers` going by it. A client and a world, rather than a third kind of member
- **Asked by Signal Box** (its milestone 4, T2, measuring its Rehearsal scenario): a way to keep **message events for some entity types only**, or none. A history keeps a `delivered` event for every message to an entity, and a railway's entities talk constantly: each area's field reports every 500 ms, every cab is driven every 500 ms, every radio message is two deliveries. In a twenty-minute run of Signal Box's railway they're 97% of the history, 93 MB of it with no faults and up to 810 MB with them, and recording them took about a quarter of a run's wall time (3.24 s against 2.45 s with them skipped). None of its invariants read them: they judge the world's notes and the journal, and it runs no workload. Something like `history: { messages: false | readonly string[] }` on `ScenarioOptions`, default every entity type as now, would do, with the invariants that read message events (`atMostOnce`, `orderPerPair`) saying they need them. Additive, so a minor version.
- **Asked by Signal Box** (its milestone 3's frame budget, after its commit 2064d5b allowed 1 frame in 100 past 50 ms on CI): a **cheaper Backstage under a busy system**. At 256×, the node Signal Box shows publishes about 29,500 messages a second, which cross from its worker as about 1,020 frames and 335 KB a pace. With Backstage closed, its page has no long frame at Chromium's 10× CPU throttling. With it open, it has dozens in 15 s at 6×. Measured in [0058](decisions/0058-backstage-draws-a-busy-system-at-a-readable-rate.md) (Proposed): the selected actor's Details and Timeline redrawing every frame make the frames long, and deserializing what crosses saturates the main thread, so the page has no room to absorb them. The tree and the store cost little. The proposal is `coalesceFrames()` in `/backstage` for transports that send in batches: each actor's last few messages whole, the rest counted in a new `omitted` frame. Alongside it, the selected actor's panels redraw at most four times a second. Prototyped together, they took Signal Box's page at 6× from 21 frames a second with 30 long to 60 with none. Additive, so a minor version. **Built in 1.8.0** ([0058](decisions/0058-backstage-draws-a-busy-system-at-a-readable-rate.md)): `coalesceFrames()` and the `omitted` frame in `/backstage`, `serveBackstage` coalescing its batches, and the UI coalescing between animation frames, pacing the selected actor's panels and sharing one `state` request
- **Asked by Signal Box** (its milestone 4's open question 12, raised in its milestone 4, T7): a history that says **who held each lease**, and Rehearsal's readings of entities and lines exported. Signal Box draws a replayed run on its panel from the history alone, including which node runs each area and train. The history records `shards.acquire` and `shards.release` but not `shards.renewAll`, and an acquire's entry answers `ok` whether or not the lease was granted, so the database entries can't say who held a shard. Signal Box takes the holders from each node's own `shardAcquired` and `shardReleased` events instead, and parses `spawned` paths, `/system/sharding/<type>/<shard>/<id>`, for which shard each entity is on. A node cut off by a partition then draws as holding its shards until its own clock says the lease ran out, though the store may have granted it elsewhere first. The ask: (1) record `renewAll` in the history, and say in an acquire's and a renewal's entry which leases were granted; (2) export `shardOf` (or `entityOf`) from `/rehearsal`, so a scenario needn't parse paths; (3) export `decodeReplay`, so a scenario can read a line's seed, plan and version without decoding its base64url JSON by hand, as Signal Box's `src/rehearsal/line.ts` does. Additive, so a minor version.
