# 0047. Mutation testing covers the invariants and the actor core, where Rehearsal reaches least, and runs on demand, not on every push

- **Status:** Accepted
- **Date:** 2026-11-28
- **Milestone:** 6

## Context

Rehearsal's seeds test the cluster, and its invariants are what make a passing seed mean something. Nothing tested the invariants beyond the seven bugs planted by hand ([0040](0040-planted-bugs-are-found-by-what-they-break.md)). An invariant that passes a run it should fail is the worst bug Rehearsal can have, because it turns a million passing seeds into nothing. The actor core is the other gap. Rehearsal reaches it only through festival night, and restart limits, backoff, timer generations, ask timeouts and the system queue's order rest on unit tests. AGENTS.md's rule to break each key behaviour by hand covers what a task's author thought of, and nothing covers the rest.

## Decision

[Stryker](https://stryker-mutator.io), with its Vitest runner, mutates two targets, one at a time, and checks that the tests notice each mutant. `npm run mutate` runs both, through `scripts/mutate.ts`, and prints a row per file: killed, timed out, survived, no coverage, compile errors and the score.

- **Two targets, each with only its own tests.** The invariants, `src/rehearsal/invariants.ts`, are run against `test/rehearsal/invariants.test.ts`, `invariants-edges.test.ts` and `plants.test.ts`. The actor core is `cell.ts`, `dispatcher.ts`, `supervision.ts`, `timers.ts` and `ask.ts`. It runs against the top-level tests and the testkit's, leaving out the six that build, pack or read the package. Kept apart, a mutant in `cell.ts` never waits on festival night's hunts. The list is in `scripts/mutate.ts`, which passes each target's tests to `vitest.mutate.config.ts`. That's a flat config, which Stryker's runner needs, with the main config's aliases.
- **Settings.**
  - `perTest` coverage, so each mutant runs only the tests that reach it.
  - The TypeScript checker, on `tsconfig.build.json`, with `prioritizePerformanceOverAccuracy`. About 40% of the mutants don't compile, and Vitest's esbuild would run them anyway. Without the checker, some would survive as noise.
  - Static mutants run too. A mutant in code that runs as a file loads needs every test run again, but the targets have only 21 of them, and running them costs seconds.
  - A `timeoutFactor` of 3, not Stryker's 1.5. The planted bugs' hunts slow down when eight runners share the machine. At 1.5, two of the equivalent mutants below timed out in one full run, which counts them as killed, so the score moved from run to run.
  - Each target has its own sandbox and its own incremental file. With `--incremental`, a rerun tests only what changed, which is how the survivors were worked through.
- **A floor per target.** Each target's floor is its recorded score, rounded down: 96 for the invariants, raised from 95 when T3's split scored 96.06%, and 96 for the core. `scripts/mutate.ts` fails, naming the target, when a run scores below it. A change that weakens the tests then fails the next run, and so does a refactor that leaves an invariant less tested. T3 splits the invariants into smaller functions, and its "no lower than T2's" check is this floor.
- **Every survivor is killed or listed.** A survivor that some input could tell apart from the code is a missing test, and gets one. One that no input can is equivalent. Each is listed below, with why, and stays a survivor in the reports. None is hidden with a `// Stryker disable` comment, so the invariants, the code a reader has to trust, carry no tool's markup. When `invariants.ts` or the core changes, the run is redone, and each new survivor is killed or added here. AGENTS.md says so.
- **Built in the test, never at module level.** Stryker turns a mutant on in a `beforeAll`, once a test file's module code has run. An invariant built at module level, as `invariants.test.ts` built `kept`, `fresh` and the list of all seven, is checked with every mutant off, so the mutants in its options passed. Those three are now built in each test.
- **On demand, not on every push.** The Mutation workflow (`.github/workflows/mutate.yml`) runs `npm run mutate` on `workflow_dispatch`, uploads Stryker's HTML and JSON reports, and fails below a floor. A recorded run's scores go in `data/`, with `--record`.

### Equivalent mutants

Line numbers are those of the latest recorded run, after T3 split the invariants into named steps (2026-11-29, see Evidence).

**`src/rehearsal/invariants.ts`**, 28:

| Line | Mutant | Why no input tells it apart |
| --- | --- | --- |
| 63 | `!Number.isFinite(n)` → `false`, in `ms` | `String(Math.round(n))` of `Infinity`, `-Infinity` or `NaN` has no digits for the separator to go between, so it comes out the same. |
| 103 | `type === 'shardReleased'` → `true`, in `instances` | Only `shardReleased` has a `reason`, so only it can be `leaseLost`. |
| 180 | `pTo <= a` → `<`, and `pFrom >= b` → `>`, in `active` | At equality, the split branch keeps exactly `[a, b]` too, since the other half is empty. |
| 182 | `pFrom > a` → `true`, and → `>=` | They push `[a, pFrom]` with `pFrom <= a`, an empty or backward span, which `firstOverlap` never counts, as it needs `to > from`. |
| 183 | `pTo < b` → `true`, and → `<=` | They push an empty or backward `[pTo, b]`, the same. |
| 209, 210 | `a < spans.length` → `<=`, and the same for `b` | The extra index is `undefined`, which the next line's check skips. |
| 242 | `from < best[0]` → `false`, and → `<=` | `active` returns each instance's spans in order of time and apart, so the first overlap found is always the earliest. |
| 318 | `writes`' default `[]` → `['Stryker was here']` | With no `write` there's no `kept`, which the option check makes sure of, and `check` returns before it reads `writes`. |
| 548 | `'a message'` → `''`, in `atMostOnce` | Unreachable. A delivery is counted only when some send has its key, so `find` always finds an operation. |
| 676 | `i.from <= d.entry.time` → `true`, in `instanceOf` | `instances` lists instances in order of `from`, so the first one that ends after the delivery and started before it is also the first one that ends after it. |
| 693 | `open.delete(key)` → removed, for a stop in `shardHolds` | No later entry has that holder: a restart has a new uid. Another stop only closes its own holds. |
| 699 | the check for shard events → `false`, in `shardHolds` | Every other event goes to the release branch under the key `<holder> null null`, which no acquired hold has, since only shard events carry `entityType` and `shard`. |
| 607, 608 | `i < list.length` → `<=`, and the same for `j`, in `orderPerPair` | The extra index is `undefined`, which the next line's check skips. |
| 643 | `d1.holder !== d2.holder` → `false`, in `overtook` | `instanceOf` matches the holder, so deliveries on two holders never share an instance, and the next check skips them. |
| 666 | `a.entry.time === b.entry.time` → `true`, in `deliveredBefore` | The history is in order of time, so a delivery later in time is also later in the history, and the comparison of places gives the same answer. |
| 808 | `''` → `'Stryker was here!'`, twice, in the id of an entry with no node, in `membersAt` | Only `start`, `stop` and `event` entries use the id, and those all have a node and an incarnation. |
| 829 | `typeof event.address !== 'string'` → `false`, in `see` | Every member event has a string address, and other events set nothing in a view. |
| 833, 834 | `'leaving'` → `''`, and `'down'` → `''`, in `see` | A view's status is only compared with `'up'`. |
| 872 | `e.event.type === 'shardReleased'` → `true`, in `heldAt` | Shard events are the only ones with `entityType`, `shard` and `node`, so no other event can match a held lease's holder. `shardAcquired` is handled the line before. |
| 973 | `kill.kill === undefined` → `false`, in `failoverWithin` | A fault that isn't a kill names no node, and no instance's node is `undefined`, so it has no entities to check. |

**The actor core**, 23:

| Line | Mutant | Why no input tells it apart |
| --- | --- | --- |
| `cell.ts` 243 | `#hasState = false` → `true` | `#init` sets it before anything reads it but `inspect`, which reports `starting`, with state `undefined`, either way. |
| `cell.ts` 350, 351 | `removeWatcher`'s body → `{}`, and `#watchers.delete` → removed | They leave a stale watcher in the target's set. When the target terminates, the watcher's own check that it still watches the target drops the notification. Only memory differs. |
| `cell.ts` 460, 964 | `#tracked > 0` → `true`, and → `>= 0`, both places | `#tracked` only lets a mailbox with nothing tracked skip an `instanceof Tracked` check. Making the check anyway gives the same answer. |
| `cell.ts` 497 | `#tracked--` → `++` | An overcount only means the `instanceof` check runs when it could have been skipped. |
| `cell.ts` 869 | `#incarnation++` → `--` | It's only compared with `===` against the value a ctx captured, so any change marks old ctxs stale. |
| `cell.ts` 926 | `phase !== 'running' \|\| target === this` → `false`, → `&&`, and each half → `false` | They let a self-watch, or a watch while stopping, through. A self-watch is undone by `#unwatchAll`, at a restart or at the start of `#terminate`, before watchers are told. A watch while stopping is dropped by the phase check in `notifyTerminated`. A restarting ctx is already stale. |
| `cell.ts` 938, 942 | `target.removeWatcher(this)` → removed, in `unwatch` and `#unwatchAll` | The target keeps a stale watcher, whose notification is dropped as above, since `#watching` no longer has the target. Only memory differs. |
| `cell.ts` 965 | `if (tracked)` → `true`, → `false`, and `#tracked--` → `++` | After `#beginStop` drains the mailbox, nothing is queued again, since `#enqueue` dead-letters while stopping, so `#tracked` is never read again. |
| `cell.ts` 1026, 1029 | `#unwatchAll()` → removed, and `#watchers.clear()` → removed, in `#terminate` | A terminated cell's watches are dropped by its targets' phase checks, and nothing watches it afterwards, since a watch checks for `terminated` first. Only memory differs. |
| `cell.ts` 1049 | `typeof value === 'object'` → `true`, in `isThenable` | Only a function with a callable `then` tells them apart, and state is a plain value ([0001](0001-state-and-reducer-actors.md)). |
| `supervision.ts` 220 | `withinMs === Infinity` → `false` | With an infinite window, `now - t < Infinity` keeps every failure, so every decision is the same. The branch only stops the history from growing. |
| `timers.ts` 44 | `++#generation` → `--` | It's only compared with `===`, and never leaves the cell. Values going down are just as unique. |

## Alternatives considered

| Option | Why not |
| --- | --- |
| Run it in CI on every push | The first run took nearly five minutes for the invariants alone, more than the rest of CI together. On demand, with a floor, catches the same regressions whenever someone asks, and a change to these files says to run it, in AGENTS.md. |
| One target with all six files | `perTest` coverage would still send each core mutant to `plants.test.ts`'s hunts, which reach the core too, and a core run would go from seconds to minutes. |
| `// Stryker disable` comments at each equivalent mutant | The reports would read 100%, but `src/` would carry 52 tool comments, many of them in the invariants, the code meant to be easiest to read. A table here can be checked against the code just as well. |
| Skip static mutants (`ignoreStatic`), as the plan first said | There are 21 of them, mostly option-name lists that the option checks use, and running them all took seconds. They were all killed. |
| Mutating the cluster, persistence or Rehearsal's simulation as well | Rehearsal's seeds test those, and a mutation run across them would take hours. `plan.ts` and `shrink.ts` are a stretch goal, if time allows. |
| Without the TypeScript checker | 933 of the 2,321 mutants, 40%, don't compile. Vitest's esbuild would strip their types and run them, and some would survive as noise to read past. |

## Evidence

**Setup:** an Apple M5 Pro, macOS (darwin 25.4.0), Node 26.12.1, Stryker 10.1.1 and Vitest 4.1.12. The command is `npm run mutate -- --record`, with the default concurrency of 8 test runners.

**Scores before and after:**

| File | Before: killed, timed out / survived, no coverage | Before | After: killed, timed out / survived, no coverage | After |
| --- | --- | --- | --- | --- |
| `rehearsal/invariants.ts` | 433, 8 / 224, 28 | 63.63% | 661, 6 / 28, 1 | 95.83% |
| `ask.ts` | 47, 0 / 2, 0 | 95.91% | 52, 0 / 0, 0 | 100.00% |
| `cell.ts` | 321, 37 / 69, 8 | 82.29% | 381, 35 / 21, 0 | 95.19% |
| `dispatcher.ts` | 24, 3 / 4, 0 | 87.09% | 28, 3 / 0, 0 | 100.00% |
| `supervision.ts` | 85, 4 / 18, 0 | 83.17% | 111, 4 / 1, 0 | 99.13% |
| `timers.ts` | 47, 0 / 8, 0 | 85.45% | 54, 0 / 1, 0 | 98.18% |
| The core, all five | 524, 44 / 101, 8 | 83.89% | 626, 42 / 23, 0 | 96.67% |

Before is the first run, with static mutants skipped: 3 in the invariants and 18 in the core. After is the recorded run, with every static mutant run, and all of them killed. The invariants' run took 128 s, and the core's 53 s ([raw data](data/0047-mutation-2026-11-28.json)). The 29 and 23 survivors were the two tables above, one for one, so after is 100% of the mutants some input can tell apart. T3's split moved the invariants' rows, below. The invariants' six timeouts are loops whose counter a mutant sent the wrong way, which never end.

**What killed them:**

- **The invariants, at their edges.** `test/rehearsal/invariants-edges.test.ts` builds histories by hand, at the edges festival night's runs rarely reach. These include:
  - a pause that never ends, and a handover in the same ms;
  - a shard released by a node that no longer held it;
  - two deliveries in one ms, and a delivery in its instance's first or last ms;
  - an operation begun exactly at a bound, and a cut run's end;
  - the furthest write being neither the first nor the last to complete.

  Each violation is checked whole, message and all, since the message is what a user reads when a run fails. Most of the first run's survivors were in messages and boundaries that the real runs in `invariants.test.ts` checked only by pattern or not at all.
- **The core,** with about forty tests added to or strengthened in ten existing test files. They cover what a restart waits for, a stale ctx, a self-tell's place in the queue, timers replaced and cancelled from a stale ctx, a pipe under a signal, every option check's message, and the hooks the cluster uses.

**Two bugs it found, both fixed, with tests:**

- **`orderPerPair` reported a false violation when one client sent one message twice.** Both sends' first delivery is the same delivery, which came "before" itself. A mutant that skipped a tie with itself survived, and it was the fix. Now two sends of one message are skipped, since their deliveries can't be told apart. Festival night never sends one message twice, so no recorded run, planted bug or found plan changes, and their tests pass unchanged.
- **An actor told by a `spawned` listener, before it had started, took two turns a round.** `system.ts` publishes `spawned` between creating a cell and starting it. A listener's tell scheduled the cell, and `start()` scheduled it again, so it sat in the dispatcher's ready queue twice. With a throughput of 1, its log went `X:1, Y:1, X:2, X:3, Y:2, Y:3`. Two mutants that stopped the second scheduling survived. `start()` now schedules only a cell that isn't scheduled already. `test/dispatcher.test.ts` fails without the fix.

**The workflow, on demand:** its first run ([46218746619](https://github.com/Fours/troupe/actions/runs/46218746619)), on GitHub's `ubuntu-latest` with two test runners, scored the same as the recorded run on every file. It took 1,391 s for the invariants and 340 s for the core: 29 minutes in all, inside the job's 60.

**After T3's split (2026-11-29):** milestone 6's T3 split each invariant's `check` into named steps, under lint's complexity limit of 15, and the run was redone ([raw data](data/0047-mutation-2026-11-29.json)). The invariants scored 96.06%: 677 killed, 6 timed out, 27 survived and 1 with no coverage, in 130 s. The core, which T3 didn't touch, scored 96.67% again, with the same 23 survivors. The invariants' table above has the new lines, and each row names the function its code is in now.

- **One row fewer.** `orderPerPair`'s check for two sends of one message, the first bug above, is now part of `deliveredBefore`: a delivery isn't before itself. The test of a message sent twice kills the mutant that turns its `<` into `<=`, so the old row for `indexOf(d2) > indexOf(d1)` → `>=` is gone.
- **A first split scored lower, at 95.63%,** with two new survivors. It kept the separate check for one message sent twice, which the new comparison had made redundant, and it compared times with an early return, whose `<` → `<=` no input could tell apart. Folding both into one expression killed them. A split can add equivalent mutants as well as move them, and the floor is what showed it.
- **The floor for the invariants is 96 now,** the new score rounded down.

## Consequences

- A change to the invariants or the core has a test of its tests. A refactor that leaves an invariant less tested shows up as a lower score, or as a survivor that isn't in the tables above.
- The equivalent tables have to be kept up. A change that moves lines shifts their numbers, and the next run's survivors must still match the tables one for one. Each row names its code as well as its line, so it can be found again.
- Tests that need a mutant built inside them can't share an invariant or an actor built at module level. That's a rule in AGENTS.md now.
- About 40% of the mutants don't compile, and the TypeScript checker spends most of a run's time on them. If runs get slow, that's the first setting to look at.
