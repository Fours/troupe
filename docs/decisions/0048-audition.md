# 0048. Audition: agents with only the npm package try real tasks, checked by tests they never see, and what they get wrong is fixed where they went wrong

- **Status:** Accepted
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

### The fixes, before round two

Each mistake above got its fix where the agent was when it went wrong. Every one is TSDoc, so the API reports don't change ([0046](0046-the-api-is-a-committed-report.md)), and every `@example` in `src/` is now a block that imports what it uses and typechecks under the strict config, which `test/examples.test.ts` checks. An example that's wrong misleads more than a missing one.

| Mistake | Fix |
| --- | --- |
| Several systems on one `ManualScheduler` | `ManualScheduler`'s example: `drain`, `advance` and `until` for several systems. `settle` and `advance` say they watch only `kit.system` |
| Tests on real time | `createActorSystem` points tests to `createTestKit`, and so do the README's persistence section and `llms.txt` |
| Refs, `Map` and `Set` in state | `ActorDef` says what plain data is and isn't, and the README's Pitfalls too |
| An awaited `ask` in `receive` | `ActorRef.ask` and `ActorDef.receive` warn, with an example of `pipeToSelf(ref.ask(...))` |
| A rejected awaited ask stops the actor | The same warning: it's a throw in `receive`, for supervision, and a piped one is a message |
| One kit shared across tests | `createTestKit`'s example: a kit per test in `beforeEach`, shut down in `afterEach` |
| `any` and casts around `ask` and `kit.events` | `ask`'s example over a union protocol, and `TestKit.events`'s, narrowing with `Extract<SystemEvent, ...>` |
| A snapshot proved by spying on `journal.read` | `snapshots` says `recovered` carries `snapshotSeq`, with an example |
| `pollMs` lowered for tests | `pollMs` and `TestKit.advance` say time moves only in `advance`, which runs a poll at once |
| An invariant in completion order | `Invariant.check`'s example compares only with operations completed before the invoke, and the README's "Writing an invariant" says why |
| `kept` that sums the adds | `kept` says to find the write's own event, and to call it with no options when nothing can find it |
| A failure shrunk for another invariant | `Failure.invariant`, `ScenarioOptions.invariants` and the README: the first in the list that the run violated |
| No `random` on each node | `ActorSystemOptions.random` names what the cluster draws from it, and says to give each node its own `seededRandom` |
| In-memory stores on `Date.now` | `inMemoryShardStore` warns, `inMemoryPersistence` says what its clock stamps, and the README's sentence now passes the scheduler's clock |
| Guessing `sharding.init`'s type | `Sharding.init`'s example names `EntityType<M>` |
| Awaiting `leave()` or `terminate()` undriven | `Cluster.leave`, `whenUp` and `ActorSystem.terminate` say they resolve only while time moves |
| Reading the compiled JS | `restartWithBackoff` says the mailbox keeps what arrives during the wait, with an example. `snapshots.every` and `projection` say when snapshots and offsets are saved, `advance` how it drives time, and `Failure.shrunk` how a failure is shrunk |

Two mistakes made once got fixes too, since each was cheap and cost a run many turns: `README.md` is in `package.json`'s `files`, though npm ships it anyway, since one run read `files` and concluded it wasn't, and `Cluster.leave` and the README's Failover say that an ask sent the moment a leave completes can be lost, and to retry.

The guide for agents is `llms.txt`, at the package's root and the site's, in the [llms.txt](https://llmstxt.org) convention. It's 11 KB, well inside what an agent's tools show whole, and the README's first lines, the part a preview shows, point to it. It has the model in six rules, the entry points, and what every round one run needed before it started: test on the testkit, keep state plain, and pipe asks between actors. Its code is one program, typechecked and run by `test/readme.test.ts` with assertions of its own: two actors that ask each other, settled with no time passing, a worker restarted with backoff at 100 and 300 ms, and a cart recovered from a snapshot.

### What round one shows

- **Every run passed.** Pass rate doesn't separate the docs from the agent's persistence. What does is the mistakes, and the ones kept in a passing solution: refs in state, an awaited ask, tests on real time, an invariant with false alarms.
- **Agents read the `.d.ts` files more than the README.** The README is 50 KB. In 19 of the 36 runs, reading it whole came back as a 2 KB preview with the rest saved to a file, and no agent opened the file. They grepped it for a section, or read the TSDoc instead. Every Haiku run on task 2 missed the README's Pitfalls this way, which is why a warning that matters has to be on the declaration it's about.
- **Haiku is where the gaps show.** Sonnet's mistakes were mostly in what it kept: the right API, a fragile test. Haiku's cost it turns: three times Sonnet's on task 4.

### What the harness got wrong, and how it was fixed

- **Binding a port.** The first sandbox couldn't bind one on loopback, so every task 6 run's `node main.ts` failed with `listen EPERM`. Those runs passed only because the check runs outside the sandbox. `allowLocalBinding` fixed it, `--probe` checks it, and task 6 was run again.
- **A shared temp folder.** Claude Code gives Bash a `TMPDIR` of its own, `/tmp/claude-<uid>`, shared by every session on the machine, whatever `TMPDIR` the run is given. Round one ran three at a time, and task 6's Haiku runs all wrote `$TMPDIR/main-run.log`, so two read each other's server. Those three were discarded and run again, one at a time. The sandbox now denies reads of every Claude session's folder but the run's own, and runs default to one at a time, since files written straight into the shared folder can still collide. No run read another run's folder or another session's: their transcripts show none.
- **Long outputs.** Claude Code saves a long output in the run's own folder of `~/.claude/projects`, under the home folder, which the sandbox denies. No round one agent tried to open one, so it changed nothing here. For round two, the sandbox lets that one folder back in, and `--add-dir` lets the file tools into it, since `--restricted` keeps them in the run's folder. A deny rule wins over an allow rule, and holds for the paths a Bash command names, so the deny of all of home became a deny of each entry on the way down but the one that leads to the run's folder. `--probe` now prints a long output and reads it back both ways, and still can't read the repo, list the home folder or write to it.

### Round two

**Setup:** the same machine and Claude Code, `@kylewillett/troupe` at 9eb1bc9, the fixes above on 1.1.0, from `npm pack`, and `npm run audition -- --round 2 --tarball audition/runs/packages/troupe-9eb1bc9.tgz`, one run at a time, 2026-11-29. Raw data: [data/0048-round-2-2026-11-29.json](data/0048-round-2-2026-11-29.json), every run's metrics, each of round one's mistakes with the runs that made it again, and round two's own.

Every run passed its check again, and its own tests. Round one's numbers are first, then round two's, measured as before.

| Task | Model | Passed | Turns | Tries | Failed tries | Corrections | Cost, USD | Time, s |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1. Backoff worker | Sonnet | 3 of 3 | 7 → 5 | 1 → 1 | 1 → 0 | 0 → 0 | 0.41 → 0.32 | 33 → 30 |
| | Haiku | 3 of 3 | 15 → 10 | 3 → 2 | 1 → 0 | 1 → 0 | 0.05 → 0.04 | 68 → 62 |
| 2. Asking actors | Sonnet | 3 of 3 | 10 → 6 | 2 → 1 | 4 → 1 | 0 → 0 | 0.67 → 0.68 | 71 → 78 |
| | Haiku | 3 of 3 | 12 → 14 | 2 → 2 | 1 → 1 | 0 → 0 | 0.06 → 0.09 | 102 → 147 |
| 3. Cart | Sonnet | 3 of 3 | 11 → 7 | 2 → 1 | 3 → 0 | 0 → 0 | 0.64 → 0.57 | 61 → 55 |
| | Haiku | 3 of 3 | 14 → 12 | 3 → 2 | 1 → 0 | 1 → 0 | 0.08 → 0.07 | 104 → 99 |
| 4. Sharded counter | Sonnet | 3 of 3 | 10 → 11 | 1 → 3 | 0 → 2 | 0 → 0 | 0.68 → 0.67 | 55 → 70 |
| | Haiku | 3 of 3 | 32 → 16 | 7 → 4 | 5 → 4 | 3 → 1 | 0.23 → 0.09 | 202 → 134 |
| 5. Rehearsal | Sonnet | 3 of 3 | 15 → 9 | 7 → 2 | 5 → 0 | 0 → 0 | 0.83 → 0.69 | 96 → 56 |
| | Haiku | 3 of 3 | 18 → 17 | 6 → 4 | 3 → 0 | 3 → 0 | 0.14 → 0.09 | 155 → 119 |
| 6. Backstage | Sonnet | 3 of 3 | 7 → 12 | 1 → 1 | 0 → 1 | 0 → 0 | 0.32 → 0.50 | 35 → 58 |
| | Haiku | 3 of 3 | 13 → 18 | 3 → 5 | 0 → 1 | 0 → 1 | 0.05 → 0.06 | 63 → 90 |

The round cost $3.90, against $4.15. The medians of turns add up to 137, against 164, and failed tries to 10, against 24. Every run read `llms.txt`, by its transcript. `summary.json`'s list of the package files a run read misses a read made after a `cd` into the package, so it shows 25, which is why the transcripts were read for this. Some of the README was read in 28 runs, against 35, mostly a section found by grep: in round one, 19 runs had read it whole and got a preview.

The same reviewers read round two's transcripts, given round one's mistakes for their task, and asked for evidence that each fix was read and what the agent did with it. I checked the reports against the transcripts and solutions as before.

#### Round one's mistakes in round two

| Mistake | Round one, runs | Round two, runs | What the transcripts show |
| --- | --- | --- | --- |
| Several systems on one `ManualScheduler` | 6 | 0 | Every task 4 run copied the example's `drain`, `advance` and `until` |
| Tests on real time | 7 | 0 | Every run of tasks 2 and 3 tested on the testkit |
| Refs, `Map` and `Set` in state | 4 | 0 | Refs travel in messages or are closed over |
| An awaited `ask` in `receive` | 3 | 2 | Both read the warning, and awaited on purpose, in `try`, to keep a limit per customer right: see below |
| A rejected awaited ask stops the actor | 2 | 0 | |
| One kit shared across tests | 3 | 0 | But two runs named probes with `Math.random`: see below |
| `any` and casts around `ask` and `kit.events` | 5 | 1 | `replyTo: any` in a test helper. Every run narrowed `kit.events` with `Extract` |
| A snapshot proved by spying on `journal.read` | 4 | 0 | All six asserted `snapshotSeq` |
| `pollMs` lowered for tests | 3 | 0 | |
| An invariant in completion order | 4 | 0 | All six took the floor at the invoke, copying `Invariant.check`'s example almost word for word |
| `kept` that sums the adds | 4 | 0 | All six called it with no options, and said why |
| A failure shrunk for another invariant | 3 | 0 | All six listed their own first |
| No `random` on each node | 3 | 0 | |
| In-memory stores on `Date.now` | 2 | 0 | In task 4. Two runs of other tasks left `inMemoryPersistence()` on it, where nothing reads a timestamp |
| Guessing `sharding.init`'s type | 2 | 0 | But two gave it the wrong `S`: see below |
| Awaiting `leave()` or `terminate()` undriven | 2 | 0 | |
| Reading the compiled JS | 11 | 5 | One grep or `head` each: an event's field, an address rule, replay's wording, the server |

#### Round two's own mistakes

These were made in more than one run, and were fixed after round two, where the agent went wrong. No round has tested these fixes.

| Mistake | Runs | Fix |
| --- | --- | --- |
| No real-time setup in `llms.txt`: task 6's runs grepped the `.d.ts` files for `createActorSystem`, `ctx.spawn`, timers and `close`, 2 to 4 turns each, where round one had read the README's sections | all six of task 6 | An "On real time" section, typechecked and run: a supervised parent, a periodic timer, `serveBackstage`, and stopping. The README's sections it left out |
| A limit per customer checked before a piped ask returns, so two orders from one customer both pass. Four counted orders in flight, two awaited the ask, two looked for a stash | all six of task 2 | `ask` and `llms.txt`: count the request as in flight in state in the same step, since there's no stash |
| A failed internal ask logged, and the customer's `replyTo` never answered | 2: sonnet-3, haiku-1, 2, 3 | `ask` and `llms.txt`: answer the `replyTo` you carried, even on failure |
| An invariant that tracks operations by id, whatever their entity type, copied from the example | 5: sonnet-1, sonnet-3, haiku-3 | `Invariant.check`'s example looks at the counter type alone |
| Probe names made unique with `Math.random`, or a named probe made in a loop | 3: sonnet-2, sonnet-3, haiku-3 | `llms.txt`: a probe per test, and `kit.probe()` generates a name |
| Guessed which `.d.ts` file holds a name: `persistent-actor.d.ts`, `supervise` in `actor.d.ts`, `SystemEvent` in `events.d.ts` | 6, in tasks 1 and 3 | `llms.txt` names each entry point's files |
| `sharding.init<M, S>` given a persistent entity's state as `S`, which is `PersistentState<S>`: TS2322 | 4: sonnet-3, haiku-3 | `Sharding.init`: let them be inferred, and what `S` is |
| Copied `advance` into helpers that can run while a caller advances, where `advanceTo` can be asked to go back, and throws. No run hit it | 4: sonnet-1, sonnet-2, haiku-1 | The example clamps each step at `now()`, and says virtual time costs real turns |
| Doubted `e.at` exists, since an event's member doesn't declare it | 1: haiku-1, haiku-3 | `llms.txt`: every event has `seq` and `at` |
| Grepped the compiled JS for replay's wording | 5: haiku-1, haiku-2 | `Replayed.message` gives its forms, and says to test `reproduced` and `found` |
| Cast `ctx.child(name)` to the child's protocol, unsure it was meant, after a type error: the docs said to find children with it, and not how to send to one | 6: sonnet-2, haiku-1 | `ActorContext.child`, the README and `llms.txt`: give it the protocol you spawned it with |
| `server.d.ts` declares internals its entry point never exports | all six of task 6, as noise | Not fixed: `@internal` with `stripInternal` changes the build |
| Every op id kept in persistent state, unpruned, to make retries safe | 4: sonnet-1, sonnet-2 | Not fixed: how a write is made idempotent is the application's |
| `!` where a narrowed local would do | 2: sonnet-1, sonnet-3, haiku-2 | Not fixed: style |

#### What the harness got wrong in round two

- **Shells and tools.** The sandbox's shell is zsh, and the machine macOS, so `${PIPESTATUS[0]}`, an unquoted `--include=*.d.ts`, `timeout` and GNU `sed -i` failed, in six runs, a turn or two each.
- **A `cd`, then a read.** Three runs had a `cd` into the package and a `cat` refused: Claude Code couldn't resolve the `cd`, and named one of the deny rules round two added, on `~/.CFUserTextEncoding`. The rules that let a run read its long outputs cost those turns.
- **Noise.** Node and `npx` print six "failed to copy trust settings" lines each in the sandbox, and npm its update notice: 105 lines in task 6's transcripts, against 40 in round one's.
- **Processes across calls.** One run couldn't kill a server it had started in an earlier call, and left it running. It was still serving after the round, beside one a round one run had left, and both were killed by hand.

#### What helped, and what didn't

- **A guide that's short enough to read whole was read by every run.** In round one, the README came back as a preview in 19 runs. `llms.txt` came back whole in all 36, and the README's first lines pointing to it worked. The mistakes it names before a run starts, tests on real time, refs in state and a kit per test, went to zero.
- **An example on the declaration is copied, so it has to be right.** The two examples written for round one's worst mistakes, several systems on one scheduler and an invariant that compares in invoke order, were copied almost word for word in every run that needed them, and those mistakes went to zero. So did the example's one flaw: three runs kept an invariant that ignores the entity type, as the example did.
- **A warning with a reason gets weighed, not obeyed.** Two runs read that an awaited ask blocks the mailbox, and awaited on purpose to keep a check right, since nothing said how else to. A warning needs the way to do it instead, which round two's fix adds.
- **Haiku gained most.** Its turns on the cluster task halved, 32 to 16, and its failed tries on Rehearsal went from 3 to none. Sonnet's failed tries fell from 13 to 4.
- **Backstage got slower.** Round one's runs had read the README's sections for a system on real time. Round two's read `llms.txt` instead, which had none, then grepped the declarations for each piece, in noisier output. The guide replaced the README for agents, so what it leaves out costs more than before.
- **Pass rate still says nothing.** Every run passed both rounds. Task 2's limit per customer has a race that every round two run saw, and that the reference shares and the check doesn't test.

## Consequences

- The fixes are TSDoc, README and `llms.txt`, at the declaration each mistake was made at, and every `@example` and `llms.txt`'s code is typechecked, and the guide's run, so a fix can't go stale without a test failing. Round two's own fixes are untested by a round: a third round would test them.
- A guide for agents replaces the README for them. Whatever it leaves out, they look for in the declarations, so a task it doesn't cover gets slower, as Backstage's did.
- For a round three, the harness should run Bash in bash or say it's zsh, quiet npm's update notice and the sandbox's certificate lines, kill whatever a run leaves running, and find a way to let a run's long outputs in that doesn't trip a `cd`. And `summary.json` should count reads made after a `cd`.
- The checks are as easy to pass as they are, which is the point of a check of behaviour, but kept mistakes would fail a stronger one: in round one, an invariant that compares in completion order, and a cart test on real time; in round two, orders from one customer at once in task 2, whose reference needs the fix too. Every solution is kept, so a stronger check can score both rounds again.
- Findings that are features, not docs, are out of this milestone's scope: a helper in `/testkit` that drives several systems on one scheduler, which every task 4 run still writes, now from the example; a region that reroutes a message to a node that has left gracefully rather than dropping it; and `.d.ts` files that declare only what an entry point exports, with `stripInternal`.
- A round costs about $4 and an hour at one run at a time, on the runner's Claude login: round two was $3.90. It never runs in CI.
