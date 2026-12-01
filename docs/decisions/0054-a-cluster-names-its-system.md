# 0054. A cluster names the system that joined, so a library needs only the cluster

- **Status:** Accepted
- **Date:** 2026-12-01
- **Milestone:** After 6, for Steadfast's milestone 5

## Context

A library on top of sharding often needs actors of its own on the node, beside the entities it routes to. Steadfast's milestone 5 is the first: its handle on a sharded run spawns a local actor that renews a watch on the run, hears its progress, and asks again when an ask goes unanswered, since remoting is at most once ([0026](0026-remoting-is-at-most-once-behind-a-transport.md)). Spawning needs the `ActorSystem`, and a `Cluster` didn't say which system it belonged to. So the library had to take both, and trust the caller to pass a matching pair. Passing another node's system, which is easy in a test or a page with several nodes on one scheduler, would put those actors on the wrong node with nothing to say so until a failover or a shutdown.

A cluster already belongs to exactly one system for its whole life: `joinCluster(system, …)` makes it, a system can join only one cluster, and `system.terminate()` makes the node leave ([0028](0028-membership-is-gossiped-with-automatic-downing.md)).

## Decision

`Cluster.system` is the system passed to `joinCluster`, read-only on the frozen cluster object. A library that takes a cluster spawns its actors there.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Libraries take the system and the cluster | Two arguments that must match, with no way for the library to check they do. The mismatch fails late, and only under a failover or a shutdown |
| `clusterOf(system)`, a lookup from a system to its cluster, as Akka's `ClusterSharding(system)` | A registry beside the objects, for a relationship that's already one-to-one. Libraries would still take a system and look up something that may not be there |
| Keep a cluster a narrower capability than its system | It isn't narrow now: `leave()` takes the node out of the cluster. And code in one process isn't a security boundary |

## Evidence

**2026-12-01:** `test/cluster/membership.test.ts`, "names the system that joined, on every node": on three nodes in one process, each node's `cluster.system` is its own system, no two are the same, and the cluster object is frozen. Leaving `system` off the cluster object makes it fail. The API report for `/cluster` gains only the field.

## Consequences

- A library on sharding takes one argument and can't be handed a mismatched pair. Steadfast's `shardRuns(cluster, agent, options)` keeps that signature.
- Whoever holds a cluster holds its system: they can spawn under `/user` and terminate the node. That was already true in practice of anyone who could call `leave()`.
- A fake `Cluster` in a test needs a system too.
