# 0053. An entity type can name a message its entities are told on a handoff, and the shard waits a bound for each to stop itself

- **Status:** Accepted
- **Date:** 2026-12-01
- **Milestone:** 6, after its tasks, for Steadfast's milestone 5

## Context

When a shard moves, by a rebalance or a graceful leave, [0030](0030-shards-are-placed-by-rendezvous-hashing.md) drains it: each entity finishes what's in its mailbox, a persist included, and stops, and only then is the lease released. That covers what the mailbox shows, but not what an entity has in flight outside it: a child's call, a piped promise, a timer. Those are cut off at the drain, as a kill would cut them.

Steadfast's runs are entities whose model and tool calls run in children ([Steadfast's milestone 5](https://github.com/Fours/steadfast/blob/main/docs/milestone-5.md)). Cut off by a drain, a model call is made again on the next node, which costs tokens, and a tool that isn't idempotent is reported as interrupted. That's right for a kill, and wrong for a rolling deploy, where every node leaves in turn and every run in flight would lose its step. Steadfast can't drain its runs itself before `cluster.leave()`: that covers a leave but not a rebalance, which Troupe starts on its own.

## Decision

- **`EntityTypeOptions.handoff: { message, waitMs }`.** On a drain, the shard tells each entity `message`, after whatever is already in its mailbox, and waits for it to stop itself. An entity stops by `ctx.stop()` once its work is done. Akka calls this `handOffStopMessage`.
- **The bound is `waitMs`,** 10,000 by default. An entity still running then stops once its mailbox is empty, as one without the option does, so whatever it still has in flight is cut off as a kill would cut it, and the shard logs a warning that names it. Only once every entity has stopped is the lease released, as before. A drain without the option is unchanged.
- **A lost lease, a downed node and a kill never wait.** A shard whose lease runs out stops at once, mid-wait included, since another node may be about to start its entities ([0029](0029-a-shard-is-owned-by-whoever-holds-its-lease.md)). The lease is still renewed while a shard waits, as it is while an entity finishes a persist.
- **Not on passivation.** Passivation stops an idle entity, which has nothing in flight to wait for, and `remember` types, which are the ones that need a handoff, can't passivate.
- **The message is the type's own.** `sharding.init` checks that it encodes as JSON plus refs ([0025](0025-messages-on-the-wire-are-json-plus-refs.md)) and throws a `TypeError` if it doesn't. It's encoded once, and each entity gets a decoded copy of its own, as any message to an entity is. The type's `schema` doesn't check it, since no caller sent it, and an async schema couldn't be checked at `init`.
- **What arrives while an entity is asked waits for its next incarnation,** as what arrives while it stops does now. In practice nothing does, since a shard's region holds its messages from the moment its handoff begins.
- **An entity that stops when told isn't forgotten,** since the shard asked it to stop. A `remember` type starts it on the shard's next node without a message.
- **Rehearsal needs no change.** A graceful leave in a plan calls `cluster.leave()`, which drains with the message. A rebalance does too.
- It's a minor version, 1.3.0: one optional field on `EntityTypeOptions`, which [0039](0039-what-1-0-promises.md) allows.

## Alternatives considered

| Option | Why not |
| --- | --- |
| No change: a drain stops each entity after its mailbox, and its work in flight is redone or interrupted, as after a kill | Every rolling deploy would interrupt every tool call in flight that isn't idempotent, and repeat every model call in flight, across every run |
| The user drains entities before `cluster.leave()` | It covers a leave but not a rebalance, which Troupe starts on its own, and every user would write it again |
| Wait with no bound | One entity that never stops would hold its shard, and the node's leave, for good |
| Stop the entity outright at the bound, rather than once its mailbox is empty | A persist the entity began would be cut off mid-write. Its mailbox is the part the drain already knows how to finish |
| The type's `schema` checks the message | An async schema can't be checked at `init`, so a bad message would fail at the first drain, not where it's passed in |
| Tell the message on passivation too | An idle entity has nothing in flight, and `remember` types can't passivate. A later version can add it if a type needs it |

## Evidence

**2026-12-01:** `test/cluster/handoff-message.test.ts`, six tests on the in-memory network with leases scaled down (2 s ttl, renewed every 500 ms). Each entity's work is a promise the test holds, piped to the entity, so it's in flight outside the mailbox:

- A node leaves while two of its entities have work in flight. Each is told the message, with a copy of its own. For 4.5 s, past the lease's ttl, neither stops and the lease isn't released. Once the work is let go, it finishes on the leaving node, each entity stops before its lease goes, and the remembered entity starts on another node, where two messages sent during the drain arrive in order.
- An entity whose work never finishes, with `waitMs` 3,000, is still running 2.8 s after the leave and stopped by 3.2 s, with the warning logged.
- With renewals failing from 500 ms into a drain with `waitMs` 60,000, the lease is lost and the entity stops within the ttl, its work unfinished.
- Without the option, the same leave stops the entity at once, and its work, let go afterwards, never finishes.
- A rebalance to a third node that has just joined waits for an entity's work in flight. Three rebalance rounds later the shard hasn't moved. Once the work finishes, the lease goes, and the new node starts the remembered entity without a message.
- Bad options throw from `sharding.init`, a message that isn't JSON among them, and a type that refused a bad option can still be registered.

`test/rehearsal/handoff-message.test.ts`: three hosting nodes, a spare and a client, with jobs that run 200 to 1,500 ms on a timer and note when they begin and finish. An invariant of the test's own, `leavesFinishWork`, fails if an incarnation that left gracefully, not one that was downed, left a job unfinished:

- With only leaves and joins, on 20 seeds (26 leaves), every invariant held, Troupe's `oneLiveInstance`, `atMostOnce`, `orderPerPair`, `failoverWithin` and `recovers` among them, and 333 jobs finished on nodes as they left.
- With kills, pauses, joins and network faults too, on 20 seeds, everything held.
- Without the message, `leavesFinishWork` fails within 20 seeds with leaves only, so the scenario sees what the option changes.
- With the `early-release` plant, which releases the lease when the drain starts, `oneLiveInstance` fails within 20 seeds: the invariant sees an entity that's still finishing.

Over 500 seeds, leaves and joins alone found nothing. With every node and network fault, seed 138 failed `failoverWithin`. Its plan shrank to one kill, 3.2 s in, of the node that restarts 2.7 s later as the shard's desired owner. It fails the same way without the message, and has nothing to do with a drain: no other node took the remembered entity's shard before the bound. It's raised apart from this record.

Broken to see them fail:

- Never telling the message, so every drain stops at the mailbox: four of the six cluster tests fail.
- A bound a thousand times longer: the `waitMs` test fails.
- Forgetting an entity that stops when told: the rebalance test fails, since nothing starts it on the new node.
- One copy of the message shared by every entity: the first leave test fails.
- Holding nothing for an asked entity, so what reaches it goes to it: nothing fails, since the region holds the shard's messages from the start of its handoff. That's why the decision says "in practice nothing does".

## Consequences

- A type whose entities have work in flight outside their mailbox can move without losing it, across a rebalance or a rolling deploy. Steadfast's runs will finish their model and tool calls before they move.
- A graceful leave can take up to `waitMs` longer, and a rebalance holds one of its `maxHandoffs` slots for as long. Choose `waitMs` from the longest call an entity waits on, and keep it short of how long a deploy will wait for a process to exit.
- While a shard waits, its entities take no new message, and asks to them wait for the next node. An ask's timeout should allow for `waitMs`.
- An entity that ignores the message costs a drain `waitMs` and a warning, and then stops as it would have without the option.
