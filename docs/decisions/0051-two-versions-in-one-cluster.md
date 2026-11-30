# 0051. A cluster on two versions is tested, 1.0.0 from npm beside the build, both ways

- **Status:** Accepted
- **Date:** 2026-11-30
- **Milestone:** 6

## Context

[0039](0039-what-1-0-promises.md) promises the cluster's wire protocol across a major version, which is what lets a running cluster be upgraded a node at a time, or rolled back when a deploy goes wrong. Nothing tested it. 0039 said so itself: no test ran a cluster with nodes on two versions. Every test ran one build, so a change to what regions send each other would pass every test there is and break the first rolling upgrade. 1.1.0 and 1.2.0 changed no frame, but T3 rewrote membership's option checks, and the next feature Audition suggested, rerouting a message after a graceful leave, would change handoff.

## Decision

- **`test/multiprocess/versions.test.ts` runs festival night on two versions,** on real processes over TCP and Postgres with the default timings, in `npm run test:cluster` and CI's cluster job. Two tests:
  - **An upgrade:** three nodes and the crowd start on 1.0.0. Each node in turn leaves gracefully and comes back at its address on the current build. After the first, with one node new and two old, the new one is killed with `kill -9`, and its shows must answer from the old nodes within failover.test.ts's 15 s. It comes back on the current build, and the roll goes on.
  - **A rollback:** the same, from the current build to 1.0.0, with the crowd on the current build, so between the two tests old and new each route to the other.
- **The old version is 1.0.0,** the oldest of this major, so the widest gap the promise covers. It's the dev dependency `troupe-1.0.0`, an npm alias, so `npm ci` installs it pinned by the lockfile's integrity, and a test needs no network. A 2.0.0 moves it to 2.0.0.
- **An old node runs today's `examples/cluster/`,** from a folder of its own outside the repo: a `package.json` of its own, so `@kylewillett/troupe` can't resolve to the repo, and `node_modules` linking 1.0.0 and `pg` (`test/multiprocess/versions.ts`). The example hasn't changed since 1.0.0, and the code under test is the library. So `examples/cluster/` keeps to 1.0.0's API, which AGENTS.md says. Each process's `up` line says which version of the package it loaded, read from the `package.json` it resolved, and the test checks each one, so a wrong link can't pass as a mixed cluster.
- **What must hold:** each step ends with every show answering from its desired owner, both versions answered the crowd while the cluster was mixed, every acknowledged sale is in the journal, no two incarnations of a show wrote at once, and no node logged a `JournalConflictError`.
- **An ask may time out only where it would on one version.** That's an ask sent in the kill's failover, or one sent within 500 ms of a leaving node giving its shard up. That second edge is documented on `Cluster.leave` and in the README's Failover: an ask sent the moment a leave completes can be routed to the node that left by one that hasn't heard yet. Any other timeout, and any error, fails the test. The check runs once the crowd has stopped, when every ask has finished, so an ask isn't blamed on the step after the one that lost it.

## Alternatives considered

| Option | Why not |
| --- | --- |
| The latest published version too, or instead | It doubles the run for little: 1.0.0 is the widest gap, and a break against 1.2.0 that 1.0.0 doesn't see would need a frame added in a minor and then changed, which 0039 already forbids |
| A copy of the `v1.0.0` example kept with the test | More faithful to a real upgrade, but eight files duplicated, and what's under test is the library, not the example. It's the fallback if the example ever needs an API 1.0.0 doesn't have |
| Installing 1.0.0 from npm when the test runs | The test would need the network, and the version would be checked by nothing. The lockfile pins it |
| The upgrade alone | Rolling back is what happens when a deploy goes wrong, and it's the direction where a new node's frames meet old nodes that can't know them |
| Rehearsal, with two builds in one process | Rehearsal runs one build. Two versions in one process would need two copies of every module, and the promise is about processes |
| No ask lost to any graceful leave, as failover.test.ts asserts for one | The first runs failed on it, on the leave edge above, in clusters on one version as well as two. That's the documented limitation, not a break between versions |

## Evidence

- **Runs:** both tests passed in five runs in a row, on an Apple M5 Pro, Node 26.12, Postgres 18 in Docker, about 50 s for the two. In one run, the upgrade's kill had shows answering from the old nodes after 8.5 to 10.7 s, with 66 asks timing out in the failover and none at a leave. The rollback's had them after 8.1 to 11.1 s, with 48 timing out in the failover and 1 at a leave.
- **The leave's edge, before the check allowed it:** in 36 runs of the roll, on two versions and on one, 3 lost asks outside a failover, each sent within a few ms of a leaving node releasing the show's shard. One of them was in a rollback where the crowd and the leaving node were both on the current build. So it's the edge `Cluster.leave` documents, in today's code too, not a break between versions. `region.ts`, `shard.ts`, remoting and the wire format haven't changed since 1.0.0. Nineteen runs on the current build alone lost none, so it's rare there, but not absent.
- **The test can fail:**
  - With `PROTOCOL` bumped to 2 in `src/cluster/remoting.ts`, the upgrade failed with node-1's shows never answering on the new build, and the rollback with node-3 never coming up on 1.0.0.
  - With regions' `deliver` renamed `deliverV2`, on both the sending and the receiving side, so the new build still talks to itself, both tests failed at the first step that mixed versions. failover.test.ts, on one build, passed.

## Consequences

- A change to what nodes send each other now fails CI unless 1.0.0 still understands it, which is the reviewer's cue that it's a major version, or needs an optional field instead.
- `examples/cluster/` is held to 1.0.0's API. If it needs more, the old node gets a copy of the `v1.0.0` example, per the table above.
- test:cluster takes about 50 s longer, inside the cluster job's 15 minutes.
- The leave edge is still there. Rerouting a message for a holder that left gracefully, which spec 6's open question 5 suggests, would close it. The exemption here should then go too.
