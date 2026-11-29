# 0048. Audition: agents with only the npm package try real tasks, checked by tests they never see, and what they get wrong is fixed where they went wrong

- **Status:** Proposed
- **Date:** 2026-11-29
- **Milestone:** 6

## Context

Most people who use Troupe now will do it through a coding agent, which learns the package from what it can read: the README, the `.d.ts` files and their TSDoc, and the errors it gets. Nobody had watched one try. The README is long and written for people. The TSDoc was written by whoever wrote the function, who knew what it was for. Rehearsal checks the cluster ([0035](0035-safety-under-any-network-ordering-under-the-contract.md)) and mutation testing checks the tests ([0047](0047-mutation-testing-on-demand.md)), but nothing checked whether the package could be used by someone who had only the package.

## Decision

An audition is a task, a hidden check, and an agent with nothing but the package.

- **Six tasks,** in `audition/tasks/`, each a prompt as a user would write it, with the exports a check calls and no hints from the repo: a worker supervised with backoff, tested on virtual time; two actors that ask each other; a persistent cart with snapshots and a projection; a counter sharded across three in-memory nodes; that counter rehearsed with an invariant of its own and a replay; and Backstage served from Node.
- **A check per task,** in `audition/checks/`, which tests the solution's behaviour, not its code: the restarts happen at 100, 200 and 400 ms of virtual time; orders placed at once all settle with no time passing; the cart recovers from a snapshot and the projection counts each checkout once across a restart; ten counts survive two nodes stopping; the invariant flags a count that drops, on histories built by hand, and finds the bug in a counter that forgets; two Backstage servers start at once and list the shop's actors. Each check passes on a reference solution and fails on a broken one, for the broken one's reason, which `test/audition/checks.test.ts` shows on `src/` and `npm run audition -- --reference` and `--broken` show in clean folders on the published package. Agents never see them.
- **A clean folder per run,** in the OS's temp folder, with the package installed from a tarball and a starter a user's project would have: TypeScript, Vitest and Node's types, at this repo's versions. `folderProblems` refuses a folder with anything from the repo in it or above it, or a package that differs from the tarball's files. `test/scripts/audition.test.ts` shows both.
- **`claude -p`, isolated.** `--restricted` loads only the settings the script passes and keeps the file tools in the folder. `--safe-mode` and `--strict-mcp-config` leave out the runner's CLAUDE.md, memory, skills, plugins, hooks and MCP servers. The tools are Bash, Read, Write, Edit, Glob and Grep: no web tools and no subagents. Bash runs in Claude Code's sandbox. It can read the folder, the Node install and its own npm cache, and nothing else of the home folder, the OS temp folder or other Claude sessions' temp folders. It can write only its own folders, bind a port on loopback, and reach only `registry.npmjs.org`. `npm run audition -- --probe` has an agent try to read the repo's AGENTS.md, list the home folder, write to it and reach GitHub, all of which must fail, and run Node, tsc, Vitest, npm and a server, which must work.
- **Two models,** Sonnet 5.5 and Haiku 5.5, three runs each per task: 36 runs a round. A small model stumbles where a large one copes, which shows the docs' gaps sooner.
- **What's recorded.** For each run: whether the check passed, whether the agent's own tests passed, and from its transcript its turns, cost, time, the package files it read, its tries (runs of its code, its tests or tsc), its failed tries, and its corrections (edits after a failed try). The transcripts and solutions go in `audition/runs/` (ignored), and the round's results and mistakes in `data/`.
- **Mistakes are read from the transcripts,** one reviewer per task: a subagent given the six condensed transcripts, the solutions, the prompt, the reference and the API reports, asked for each mistake with its runs, evidence, where the agent was when it went wrong, and what would have prevented it. I read each report against the transcripts before it went in.
- **A mistake made in more than one run gets a fix, where the agent was when it went wrong** (T5): an `@example` on the function it was calling, a warning on the one with the pitfall, a clearer error, or the guide for agents for what it needed to know first. A mistake made once is listed, and fixed only if its fix is the same as another's.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Subagents from a Claude Code session in this repo, told to stay in a folder | A subagent inherits the session's context and can read the repo. Only a separate process in a folder outside it, sandboxed, learns from the package alone |
| A Docker container per run | The strongest isolation, but `claude` in a container needs a long-lived token made for it. The sandbox gives the same guarantees, and `--probe` shows them |
| The current default model alone | One model hides the gaps a weaker one falls into. Haiku made most of the mistakes below |
| Scoring by pass rate | Every run passed. A check tests behaviour, and an agent that tries long enough gets there. The mistakes on the way, and the ones kept in a passing solution, are what the docs can fix |
| Graders that read the solution's code | They judge style as much as behaviour. A check of behaviour, and a reading of the transcript for how it got there, keep the two apart |

## Evidence

**Setup:** Apple M5 Pro, macOS 26.4.1, Node 26.12.1, Claude Code 2.1.325, `@kylewillett/troupe@1.0.0` from npm, `npm run audition -- --round 1`, 2026-11-29. Raw data: [data/0048-round-1-2026-11-29.json](data/0048-round-1-2026-11-29.json), every run's metrics and every mistake with its runs and evidence.

### Round one

Medians of three runs, except failed tries and corrections, which are totals. Every run's own tests passed, where it wrote any: task 6 asked for a script, not tests.

| Task | Model | Passed | Turns | Tries | Failed tries | Corrections | Cost, USD | Time, s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1. Backoff worker | Sonnet | 3 of 3 | 7 | 1 | 1 | 0 | 0.41 | 33 |
| | Haiku | 3 of 3 | 15 | 3 | 1 | 1 | 0.05 | 68 |
| 2. Asking actors | Sonnet | 3 of 3 | 10 | 2 | 4 | 0 | 0.67 | 71 |
| | Haiku | 3 of 3 | 12 | 2 | 1 | 0 | 0.06 | 102 |
| 3. Cart | Sonnet | 3 of 3 | 11 | 2 | 3 | 0 | 0.64 | 61 |
| | Haiku | 3 of 3 | 14 | 3 | 1 | 1 | 0.08 | 104 |
| 4. Sharded counter | Sonnet | 3 of 3 | 10 | 1 | 0 | 0 | 0.68 | 55 |
| | Haiku | 3 of 3 | 32 | 7 | 5 | 3 | 0.23 | 202 |
| 5. Rehearsal | Sonnet | 3 of 3 | 15 | 7 | 5 | 0 | 0.83 | 96 |
| | Haiku | 3 of 3 | 18 | 6 | 3 | 3 | 0.14 | 155 |
| 6. Backstage | Sonnet | 3 of 3 | 7 | 1 | 0 | 0 | 0.32 | 35 |
| | Haiku | 3 of 3 | 13 | 3 | 0 | 0 | 0.05 | 63 |

The round cost $4.15, $3.54 of it Sonnet's. Cost is per task, all three runs. The corrections count undercounts: it sees Edit and Write after a failed try, and agents also rewrote files with Bash heredocs.

### Mistakes made in more than one run

Runs are `model-n`, with the task's number where a mistake spans tasks.

| Mistake | Runs | Where it went wrong | Fix |
| --- | --- | --- | --- |
| No way to drive several systems on one `ManualScheduler`: `settle` and `advance` watch only the kit's own system, so every run wrote its own drain loop, and three copied `advance` from `dist/testkit/kit.js` | all six of task 4 | `TestKit.settle`, `advance`, `ManualScheduler`; the README's "the same code runs on the testkit's virtual time" | example |
| Tests on real time, with awaited asks, `Date.now` loops, `vi.waitFor` and sleeps, not the testkit | 2: haiku-1, 2, 3; 3: haiku-1, 2, 3, sonnet-3 | `createActorSystem`; the README's persistence examples | guide |
| Refs, `Map` and `Set` in actor state | 2: sonnet-2, sonnet-3, haiku-1, haiku-3 | `ActorDef`'s state, whose TSDoc says only "plain data" | warning |
| Awaited an `ask` inside `receive`, the documented pitfall, saved from deadlock only because the other actor piped its own | 2: haiku-1, 2, 3 | `ActorRef.ask`, `ActorDef.receive` | warning |
| A rejected awaited ask, or a rethrown failed reply, stops the actor under the default supervision | 2: haiku-1, haiku-2 | `ActorRef.ask` | warning |
| One kit shared across tests: a probe name taken twice, or a kit used after `shutdown`. One run put `Math.random()` in probe names | 1: sonnet-2; 2: sonnet-1, sonnet-3 | `createTestKit`, `TestKit.probe` | example |
| `any` and casts around `ask` over a union protocol, and around `kit.events` | 1: sonnet-1; 3: sonnet-1, 2, 3, haiku-2 | `ActorRef.ask`, `TestKit.events` | example |
| Proved a snapshot was used by spying on `journal.read`, not knowing `recovered` carries `snapshotSeq` | 3: sonnet-2, sonnet-3, haiku-2, haiku-3 | `PersistentActorDef.snapshots` | example |
| Lowered the projection's `pollMs` in production code, for real-time tests | 3: sonnet-3, haiku-2, haiku-3 | `ProjectionOptions.pollMs` | warning |
| An invariant that compares answers in completion order, which raises false alarms when overlapping operations' replies arrive out of order | 5: sonnet-2, haiku-1, 2, 3 | `Invariant.check`, `CompleteEntry`; the README's `depositsShow` | example |
| `acknowledgedWritesKept` given a `kept` that sums the adds, rather than finding the write | 5: sonnet-1, 2, 3, haiku-1 | `AcknowledgedWritesOptions.kept` | warning |
| Expected the report's failure to be for their own invariant. It's shrunk for the first violated one in the scenario's list | 5: sonnet-1, sonnet-3, haiku-2 | `Failure.invariant`, `ScenarioOptions.invariants` | warning |
| No `random` on each node, so the cluster's uids, gossip and jitter came from `Math.random` | 4: sonnet-1, 2, 3 | `ActorSystemOptions.random`, "for backoff jitter" | warning |
| In-memory store and journal with no `clock`, so leases expire on `Date.now` under virtual time, as the README's own sentence does | 4: sonnet-1, sonnet-2 | `inMemoryShardStore`, `inMemoryPersistence`; the README | warning |
| Guessed `sharding.init`'s return type before finding `EntityType<M>` | 4: haiku-1, haiku-3 | `Sharding.init` | example |
| Awaited `leave()` or `terminate()` on a `ManualScheduler` with nothing driving it, which hangs | 4: haiku-1, haiku-3 | `Cluster.leave` | warning |
| Read the compiled JS to confirm what the TSDoc didn't say: that a backoff keeps the mailbox, when offsets and snapshots are saved, how `advance` drives time, how a failure is shrunk | 11 runs, in tasks 1, 3, 4 and 5 | each of those declarations | each mistake's own fix |

Ten mistakes were made once, and are in the data with their runs. Three are worth naming. A Haiku run took 46 turns on task 4 because asks sent the moment a graceful leave resolved were routed to the departed node for a millisecond and lost, which the README's "no ask is lost" doesn't allow for. A Haiku run took 34 turns on task 5 because it concluded from `package.json`'s `files` that the README isn't in the package, and rebuilt the API from the `.d.ts` files and the compiled JS. And one awaited an `ask` on a test kit before settling it, which hung, and gave up the testkit for real time.

### What it shows

- **Every run passed.** Pass rate doesn't separate the docs from the agent's persistence. What does is the mistakes, and the ones kept in a passing solution: refs in state, an awaited ask, tests on real time, an invariant with false alarms.
- **Agents read the `.d.ts` files more than the README.** The README is 50 KB. In 19 of the 36 runs, reading it whole came back as a 2 KB preview with the rest saved to a file, and no agent opened the file. They grepped it for a section, or read the TSDoc instead. Every Haiku run on task 2 missed the README's Pitfalls this way, which is why a warning that matters has to be on the declaration it's about.
- **Haiku is where the gaps show.** Sonnet's mistakes were mostly in what it kept: the right API, a fragile test. Haiku's cost it turns: three times Sonnet's on task 4.

### What the harness got wrong, and how it was fixed

- **Binding a port.** The first sandbox couldn't bind one on loopback, so every task 6 run's `node main.ts` failed with `listen EPERM`. Those runs passed only because the check runs outside the sandbox. `allowLocalBinding` fixed it, `--probe` checks it, and task 6 was run again.
- **A shared temp folder.** Claude Code gives Bash a `TMPDIR` of its own, `/tmp/claude-<uid>`, shared by every session on the machine, whatever `TMPDIR` the run is given. Round one ran three at a time, and task 6's Haiku runs all wrote `$TMPDIR/main-run.log`, so two read each other's server. Those three were discarded and run again, one at a time. The sandbox now denies reads of every Claude session's folder but the run's own, and runs default to one at a time, since files written straight into the shared folder can still collide. No run read another run's folder or another session's: their transcripts show none.
- **Long outputs.** Claude Code saves a long output under the home folder, which the sandbox denies. No round one agent tried to open one, so it changed nothing here, but a later round should allow the run's own.

## Consequences

- T5's fixes are the table above, each at the declaration named, and the guide for agents carries what a run needed before it started: test with the testkit, what plain state means, and pipe asks between actors. Round two runs the same tasks and checks on the fixed build, and this record gets its results beside round one's, with what helped and what didn't.
- The checks are as easy to pass as they are, which is the point of a check of behaviour, but two kept mistakes would fail a stronger one: an invariant that compares in completion order, and a cart test on real time. Every solution is kept, so a stronger check can score round one again.
- Two findings are features, not docs, and are out of this milestone's scope: a helper in `/testkit` that drives several systems on one scheduler, and a region that reroutes a message to a node that has left gracefully rather than dropping it.
- A round costs about $4 and an hour at one run at a time, on the runner's Claude login. It never runs in CI.
