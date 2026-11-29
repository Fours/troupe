# 0050. Setup gets its incarnation's clock, and an invariant can mark a violation expected

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** 6

## Context

Steadfast's milestone 4, task T4, rehearses agent runs on one node, on 1.1.0's faults and notes of a scenario's own ([0049](0049-a-scenario-can-declare-faults-and-history-entries-of-its-own.md)). Two things it needs aren't there.

**A clock.** An agent reads its wall clock to journal when a run started, when an approval was asked for and decided, and how much of its deadline is left. A stand-in for its model has to take as long to answer as the recorded model did, and stream its text through that wait, so a kill can land mid-sentence. Both need the incarnation's clock, the one its actors' timers run on, which drifts and pauses with the node. `SetupContext` gives the incarnation's `system`, and an `ActorSystem` has no scheduler. The only way to that clock is from inside an actor, through `ctx.now()` and `ctx.timers`, and a model's stand-in or an agent's clock isn't an actor.

**Expected endings.** Some runs end as their system documents, not as they were recorded: a step whose retries ran out under the plan's faults ends the run failed, as its budget says, and a kill that cut off a tool that isn't safe to repeat leaves the model told it may or may not have run. Steadfast's spec counts those apart, as Rehearsal counts lease overlaps past the margin. But `Run.expected` holds only those overlaps, and an invariant can only return violations. Steadfast could have used `ignore` on an invariant of its own, but a scenario rehearsed without that option would fail seeds on its documented limits.

## Decision

- **`SetupContext.scheduler`** is the incarnation's clock as a `Scheduler`: `now()`, `runSoon` and `setTimer`, on the node's own time. It's the clock the incarnation's system runs on, so it reads what `ctx.now()` reads in its actors, drifts with the node's drift, and holds its timers while the node is paused. A killed incarnation's clock stays paused for good, so its timers never fire, as a dead process's wouldn't. It's a frozen object with those three methods, so setup can't pause the node or change its rate, which only the plan does.
- **`Violation.expected`** is an optional reason. An invariant sets it on a violation that's a stated limit of the system under test. `checkInvariants` puts every such violation in `Run.expected`, beside the overlaps past the margin, whatever else the run found, and never among `Run.violations`. So a seed never fails on one, a replay line never records one, and shrinking never shrinks towards one. `SeedResult.expected` counts them in a seed, and `RehearsalReport.expected` counts the seeds that had any, as each did for overlaps.
- This is a minor version: both are additions to the API ([0039](0039-what-1-0-promises.md)), and nothing that worked in 1.1.0 changes.

## Alternatives considered

| Option | Why not |
| --- | --- |
| A `now()` and `setTimer` on `ActorSystem` | It's the public face of every system, and the scheduler is already chosen at creation. Code that holds a system shouldn't be able to set timers on it from outside any actor. Rehearsal's setup is the one place that needs to |
| Steadfast spawns a clock actor in setup and reads time through it | A workaround of what Troupe should have, which Steadfast's rules don't allow, and an actor can't answer a synchronous `now()` |
| The `NodeClock` itself | Setup could pause the node or change its drift, which the plan alone does |
| An invariant `expected(history)` beside `check` | Two functions that must agree on what they found. A field on the violation keeps it in one pass, and an invariant that never sets it is unchanged |
| `ignore` an invariant of Steadfast's own for expected endings | Every caller has to remember the option, or a documented limit fails seeds. And `failing` would count them as if they were failures ignored for now |

## Evidence

**2026-11-29:** `test/rehearsal/setup-clock.test.ts`, six tests:

- `scheduler.now()` reads what an actor's `ctx.now()` reads on the same incarnation, under a drift of 50,000 ppm, and the actor's three-second timer fires before three seconds of simulation time.
- A timer set through it waits its delay on the node's clock. One that falls due while the node is paused runs once it wakes, and a `runSoon` task runs.
- A timer set by an incarnation that's killed before it's due never fires, and the next incarnation's does.
- It has `now`, `runSoon` and `setTimer` and nothing else, and it's frozen.
- A violation marked `expected` is in `run.expected` and not `run.violations`, its line replays as a pass, and `rehearse` fails no seed on it and counts it in `expected` and in each seed's result. Beside it, the same invariant's unmarked violation fails the run and the seed.

Broken to see them fail: giving setup a clock of its own on the simulation, not the incarnation's, fails the first three. Keeping expected violations among the violations fails the last two.

## Consequences

- Code on a node can wait and read time on the node's own clock, so a stand-in for something slow outside the cluster takes simulated time and replays exactly from the seed.
- A scenario can state its system's limits in its invariants, and they're reported apart from bugs on every path: `run`, `rehearse`, `replay` and shrinking.
- `Run.expected` and the counts that come from it no longer mean only lease overlaps. An invariant that reads them should look at each violation's `invariant` and `expected`.
