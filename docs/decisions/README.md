# Design decisions

Each file here records one design choice: the choice itself, the alternatives, and the evidence for it. Write them for a reader, not just as notes to yourself.

They're also the public write-up. ["How Troupe works"](https://troupe.kylewillett.com/how-it-works/), a page of the demo site ([source](../../demo/src/writeup/WriteUp.tsx)), tells them as one story, and cites a record for every claim. Its charts are built from `data/` when the site builds. A test checks that the page cites every record, so a new record needs a place in the story too.

## How to add one

1. Copy `template.md` to `NNNN-short-title.md`, using the next free number.
2. Set the status:
   - **Proposed** means it's planned but not proven yet.
   - **Accepted** means it's backed by evidence or built.
   - **Superseded by NNNN** means a later record replaced it. Don't delete old records, and don't rewrite their history.
3. Add a row to the index below.
4. Put raw benchmark output in `data/`, named after the record, and link it from the Evidence section. Every set of numbers states the machine, the runtime and its version, and the exact command, so it can be rerun.

When you change a decision, update its record in the same commit as the code.

## Index

| # | Decision | Status | Milestone |
| --- | --- | --- | --- |
| [0001](0001-state-and-reducer-actors.md) | Actors are a state plus a reducer | Accepted | 1 |
| [0002](0002-async-receive-blocks-the-mailbox.md) | An async `receive` holds the mailbox until it settles | Accepted | 1 |
| [0003](0003-injected-scheduler-and-random.md) | All time, scheduling and chance go through an injected scheduler and random | Accepted | 1 |
| [0004](0004-runtime-agnostic-core.md) | The core is runtime-agnostic, and the build has no Node types | Accepted | 1 |
| [0005](0005-one-package-with-subpaths.md) | One npm package with subpath exports | Accepted | 1 |
| [0006](0006-supervision-chosen-at-spawn.md) | The parent chooses supervision at spawn, and the default is stop | Accepted | 1 |
| [0007](0007-microtask-wake-macrotask-yield.md) | The dispatcher wakes on a microtask and yields on a macrotask | Accepted | 1 |
| [0008](0008-restart-is-a-new-incarnation.md) | A restart is a new incarnation behind the same ref | Accepted | 1 |
| [0009](0009-ask-is-a-temporary-ref.md) | `ask` goes through a temporary ref and never fails fast | Accepted | 1 |
| [0010](0010-piped-asks-stay-on-the-scheduler.md) | `pipeToSelf` of an ask is delivered by the system, not through a promise | Accepted | 1 |
| [0011](0011-persisting-holds-the-mailbox.md) | Persisting and recovery hold the mailbox, so the mailbox is the stash | Accepted | 2 |
| [0012](0012-commands-return-effects.md) | Commands return effects, and state changes only through events | Accepted | 2 |
| [0013](0013-sequence-check-is-the-single-writer-backstop.md) | The journal's sequence check is the single-writer backstop, and a failed write is settled by recovery | Accepted | 2 |
| [0014](0014-events-are-json.md) | Events and snapshot states are JSON values, checked before they're written | Accepted | 2 |
| [0015](0015-journal-timestamps-come-from-an-injected-clock.md) | Journal timestamps come from an injected wall clock, and never order anything | Accepted | 2 |
| [0016](0016-postgres-appends-take-a-journal-lock.md) | Postgres appends take a journal-wide lock, so tag offsets commit in order | Accepted | 2 |
| [0017](0017-backends-add-no-dependencies.md) | Backends add no dependencies: `node:sqlite`, and a structurally typed `pg` pool | Accepted | 2 |
| [0018](0018-standard-schema-and-upcasters.md) | Event schemas use Standard Schema, with one upcaster per version step | Accepted | 2 |
| [0019](0019-how-the-benchmark-measures.md) | The benchmark is a baseline for later milestones: medians of 10 runs, each in a fresh process | Accepted | 3 |
| [0020](0020-message-events-are-opt-in.md) | Message events are opt-in per subscriber, and the sender is best-effort | Accepted | 3 |
| [0021](0021-backstage-only-watches.md) | Backstage only watches: a read-only protocol of JSON frames, with refs as paths | Accepted | 3 |
| [0022](0022-demo-drives-virtual-time.md) | The demo drives virtual time from animation frames, so pausing pauses the system | Accepted | 3 |
| [0023](0023-backstage-server-uses-sse.md) | The Backstage server uses server-sent events on `node:http`, with no dependency | Accepted | 3 |
| [0024](0024-publish-from-ci-with-provenance.md) | Publishing from CI with trusted publishing and provenance, starting at 0.1.0 | Accepted, 1.0 plan superseded by 0032 | 3 |
| [0025](0025-messages-on-the-wire-are-json-plus-refs.md) | Messages on the wire are JSON plus refs, refs travel as an address and a path, and messages to entities are always encoded | Accepted | 4 |
| [0026](0026-remoting-is-at-most-once-behind-a-transport.md) | Remoting is at most once and ordered per pair of nodes, behind a `Transport` interface, and remote asks settle through the asker | Accepted | 4 |
| [0027](0027-nodes-talk-tcp-with-a-shared-secret.md) | Nodes talk over TCP on `node:net` with length-prefixed JSON frames and a challenge-response on a shared secret | Accepted | 4 |
| [0028](0028-membership-is-gossiped-with-automatic-downing.md) | Membership is gossiped with no leader, and downing is automatic, because ownership doesn't depend on it | Accepted, downing superseded by 0042 | 4 |
| [0029](0029-a-shard-is-owned-by-whoever-holds-its-lease.md) | A shard is owned by whoever holds its lease, and the store and the holder each time the lease on their own clock | Accepted | 4 |
| [0030](0030-shards-are-placed-by-rendezvous-hashing.md) | Shards are placed by rendezvous hashing over the reachable members, and move only by handoff or an expired lease | Accepted, routing superseded by 0031, stopping after a leave by 0052 | 4 |
| [0031](0031-failover-waits-for-the-lease-not-for-downing.md) | Failover waits for the lease, not for downing: a region routes only to a holder it can reach | Accepted | 4 |
| [0032](0032-1-0-comes-after-rehearsal.md) | 1.0 comes after milestone 5, not milestone 4 | Accepted | 4 |
| [0033](0033-one-simulation-clock-and-a-clock-per-node.md) | A run has one simulation clock, each node a clock of its own on it, and every I/O call resolves on it | Accepted | 5 |
| [0034](0034-a-run-is-a-seed-and-a-plan.md) | A run is a seed and a fault plan, the plan is data, and each concern draws from its own stream | Accepted | 5 |
| [0035](0035-safety-under-any-network-ordering-under-the-contract.md) | Safety is checked under any network fault, and ordering only under faults the `Transport` contract allows | Accepted, `failoverWithin` superseded by 0040 | 5 |
| [0036](0036-timeouts-are-unknown-outcomes-settled-by-recovery.md) | Journal and shard store calls time out on the scheduler, and a timeout is an unknown outcome, settled by recovery | Accepted | 5 |
| [0037](0037-the-json-check-is-public.md) | The JSON check is public: `JsonValue`, `isJsonValue` and `jsonProblem` from the main entry | Accepted | 5 |
| [0038](0038-a-pipe-with-a-signal-ends-on-the-scheduler.md) | A pipe with a signal ends when the signal aborts, so it isn't busy work for `settle` | Accepted | 5 |
| [0039](0039-what-1-0-promises.md) | What 1.0 promises: the export lists, open unions, and a replay line within its version | Accepted | 5 |
| [0040](0040-planted-bugs-are-found-by-what-they-break.md) | A planted bug is found by what it breaks, and failover means answering again | Accepted | 5 |
| [0041](0041-a-failure-can-raise-its-backoff-delay.md) | A failure can raise its backoff delay, through the strategy's `minDelayFor`, past `maxMs` | Accepted | 5 |
| [0042](0042-keep-the-majority.md) | Keep the majority: only the larger side of a split downs the rest, and two clusters settle it when they meet | Accepted | 5 |
| [0043](0043-the-hunt-and-fencing.md) | The hunt: a million seeds pass on the fixed code, and the journal stays unfenced | Accepted | 5 |
| [0044](0044-rehearsal-page-runs-in-a-worker-and-draws-recorded-runs.md) | The Rehearsal page runs its seeds in a worker, and draws recorded runs built into the page | Accepted | 5 |
| [0045](0045-backstage-embeds-with-a-mount-function-and-react-inside.md) | A page embeds Backstage with `mountBackstage`, from an entry point that has React inside it | Accepted | 5 |
| [0046](0046-the-api-is-a-committed-report.md) | The public API's shape is a committed report, checked in CI, and a change to it is a reviewed commit | Accepted | 6 |
| [0047](0047-mutation-testing-on-demand.md) | Mutation testing covers the invariants and the actor core, where Rehearsal reaches least, and runs on demand, not on every push | Accepted | 6 |
| [0048](0048-audition.md) | Audition: agents with only the npm package try real tasks, checked by tests they never see, and what they get wrong is fixed where they went wrong | Accepted | 6 |
| [0049](0049-a-scenario-can-declare-faults-and-history-entries-of-its-own.md) | A scenario can declare faults and history entries of its own, which Rehearsal draws, shrinks and replays with its own | Accepted | 6 |
| [0050](0050-setup-gets-its-clock-and-an-invariant-can-expect-a-violation.md) | Setup gets its incarnation's clock, and an invariant can mark a violation expected | Accepted | 6 |
| [0051](0051-two-versions-in-one-cluster.md) | A cluster on two versions is tested, 1.0.0 from npm beside the build, both ways | Accepted | 6 |
| [0052](0052-a-leaving-region-says-farewell.md) | A leaving region says farewell, and sends back what reaches it until its peers have answered | Accepted | 6 |
| [0053](0053-a-handoff-can-wait-for-the-entity.md) | An entity type can name a message its entities are told on a handoff, and the shard waits a bound for each to stop itself | Accepted | After 6, for Steadfast |
| [0054](0054-a-cluster-names-its-system.md) | A cluster names the system that joined, so a library needs only the cluster | Accepted | After 6, for Steadfast |
| [0055](0055-a-scenario-can-give-its-own-version.md) | A scenario can give the version of the code under test, and a replay line records it beside Troupe's | Accepted | After 6, for Steadfast |
| [0056](0056-settle-says-whether-it-was-making-progress.md) | Settle's cap is a test kit option, and its error says whether work was still running | Accepted | After 6, for Steadfast |
| [0057](0057-a-scenario-has-a-world-beside-its-nodes.md) | A scenario can have a world beside its nodes, on simulation time and outliving every fault, and a client can host entity types | Accepted | After 6, for Signal Box |
| [0058](0058-backstage-draws-a-busy-system-at-a-readable-rate.md) | Backstage shows a busy system at the rate a person can read it: message events are coalesced where frames cross, and the selected actor's panels redraw four times a second | Accepted | After 6, for Signal Box |
