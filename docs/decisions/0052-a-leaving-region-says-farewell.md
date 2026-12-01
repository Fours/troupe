# 0052. A leaving region says farewell, and sends back what reaches it until its peers have answered

- **Status:** Accepted
- **Date:** 2026-11-30
- **Milestone:** 6, after its tasks

## Context

[0030](0030-shards-are-placed-by-rendezvous-hashing.md) has a leaving node hand every shard off, then stop its region. A message that reaches the region during a handoff waits for the shard's new home, and one that reaches it after comes back to its sender with `notOwner` and is sent again. But other nodes keep a cache of who holds each shard, and they stop routing to the leaving node only when they hear it was removed. Its region stops as its last shard goes, which is before that. A message sent in the gap, a few ms on TCP, reaches a region that no longer exists, and is a dead letter.

`Cluster.leave` and the README documented it: ask with a timeout, and retry. Audition found it (one run of task 4 lost asks sent as a leave resolved, [0048](0048-audition.md)), spec 6's open question 5 suggested rerouting, and [0051](0051-two-versions-in-one-cluster.md)'s test found it in clusters on one version as well as two: 3 asks lost in 36 runs, one of them where every process ran the current build. A sender can't retry on its own, because it can't tell a message lost from one handled before the handoff, and a second copy would be handled twice, which `atMostOnce` forbids.

## Decision

- **A leaving region says farewell.** Once its last shard has gone, where it used to stop, it sends `{ t: 'farewell', region }` to each peer region that would answer one: a member that isn't down, that this node can reach, and whose hello offered `farewell`. It stops when every one of them has answered with `farewellAck`, or `rebalanceMs` after it said farewell, whichever is first. A peer that's removed, downed or becomes unreachable meanwhile isn't waited for.
- **Until it stops, everything goes back.** A `deliver` from another region is sent back with `notOwner`, by the path that already sends back messages for shards a region doesn't hold, so its sender sends it on to the new holder. Messages waiting in a slot here would be dead letters once it stops, so in the farewell, what reaches it goes back rather than joining them.
- **A peer that hears farewell** forgets the leaving node as the holder of any shard, remembers it as departed so that a stale read of the store can't name it again (until the member is gone), and answers. Remoting keeps messages from one node to one actor in order ([0026](0026-remoting-is-at-most-once-behind-a-transport.md)), so everything the peer sent the leaving region before the farewell reached it arrives before the answer, while the region is still sending things back. Anything the peer sends after goes elsewhere.
- **Only peers that offer it.** A region's hello gains `farewell: true`, an optional field, which [0039](0039-what-1-0-promises.md) allows within a major version: 1.0.0 to 1.2.0 ignore it. A leaving region tells and waits for only the peers whose hello had it, so an older peer is never sent a message it doesn't know, and a leave in a mixed cluster isn't slowed by peers that will never answer. Those peers route to a leaving node until they hear it was removed, as before.
- **The deadline is `rebalanceMs`,** 2 s by default, rather than a new option, so nothing in the API changes. Every hosting region already ticks at it, and a peer that hasn't answered by then is unreachable in all but name.
- It's a patch version: no API changes, and nothing that worked stops working. A graceful leave takes one round trip longer, to the peers in parallel.

## Alternatives considered

| Option | Why not |
| --- | --- |
| The sender retries a message its holder never answered | It can't tell lost from handled, so a retry can deliver a message twice. That's for the caller, who knows whether their message is safe to repeat |
| The leaving region forwards what reaches it to the new holder, rather than sending it back | It would have to find each shard's new home itself, from the store, while it's stopping, for messages its peers can send on themselves |
| The leaving region waits a fixed time before it stops | It's slower for every leave and still loses messages from a peer slower than the wait. The answer says when it's safe |
| Gossip `removed` before the region stops | A node that's removed is out of the cluster, but its region still holds what it was handing off. And gossip reaches the others in its own time, not in order with what they send |
| Wait for every member, up to the deadline, without the hello's field | Every leave in a cluster with an older node would take the full deadline, and the older nodes would log a message they don't know |
| A new `farewellMs` option | An addition to the API, so a minor version, for a timing that `rebalanceMs` already measures |

## Evidence

**2026-11-30:** five tests in `test/cluster/handoff.test.ts`, on the in-memory network with 2 ms latency and leases scaled down:

- A node that hosts none of the leaving node's entities sends a note to each of them every ms while it leaves, the leave starting at 40 offsets from 0 to 39 ms on 40 seeds. Every note is handled exactly once.
- A node whose cache names the leaving node, and sends it nothing while it leaves, sends a note to each of its entities the moment its region stops, before anyone hears the node was removed. Each is handled once.
- Two of four nodes leave at once, and each stops within 1 s of its last shard going, never the 2 s deadline: each answers the other's farewell while it waits.
- With every `farewellAck` dropped, the leaving region stops 2 s after its last shard goes, not later.
- With hellos stripped of `farewell`, as an older node's are, the leaving node sends no farewell, stops within 100 ms of its last shard, and no node logs a message it ignored.

Broken to see them fail:

- Stopping as the last shard goes, as before, fails the first, second and fourth. At offset 1 the first lost 12 notes.
- A peer that answers but goes on routing to the leaving node fails the second. The first still passes, because a sender that keeps sending gets the bounces, which clear its cache too.
- Telling every peer, whether or not its hello offered farewell, fails the fifth.
- Ignoring the answers fails the third.

`test/multiprocess/versions.test.ts` ([0051](0051-two-versions-in-one-cluster.md)) now allows a lost ask at a leave only when the crowd or the leaving node ran 1.0.0. In the rollback, the crowd runs the current build, and so does each node as it leaves, two of them with 1.0.0 nodes among their peers. No ask was lost at a leave there, and the current nodes left 3 to 5 ms after their last shard went, from the shard's release to the process's `left` line, so none waited for its 1.0.0 peers. In one run, 66 asks timed out in the kill's failover and none at a leave. It passed eight runs in a row on an Apple M5 Pro. One more run, while Rehearsal's 17 workers were also loading the machine, failed both tests.

Rehearsal's festival night, on 22,000 seeds in contract mode and 22,000 in chaos mode, found no violation, with graceful leaves among its faults. The planted bugs' recorded hunts, the regression plans and the site's recorded runs still replay, so none was recorded again.

## Consequences

- A message sent to a node that leaves gracefully reaches the shard's next home, so asks across a rolling restart need no retry, as long as every node is on 1.2.1 or later. A node on an older version still routes to a leaving node until it hears it was removed.
- A graceful leave takes one round trip longer, or up to `rebalanceMs` longer if a peer that offered farewell never answers.
- The wire gains two messages and a field in the hello, all optional for older peers. A 2.0 can drop the field and wait for every peer.
- [0051](0051-two-versions-in-one-cluster.md)'s exemption for the leave's edge narrows to leaves that involve 1.0.0, as its Consequences asked.
- `Cluster.leave` and the README no longer tell callers to retry around a leave, except with nodes on older versions. Killed nodes are a different matter: an ask to a node that dies is lost, and the advice to ask with a timeout stays.
