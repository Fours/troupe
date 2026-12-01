# Milestone 6: Hardening: the API's shape, mutation testing, and Audition

Source: a review after 1.0.0 (2026-11-28) of what Rehearsal can't check. Rehearsal tests the cluster against faults, and its invariants are what make a million passing seeds mean something. Three things sit outside that. Nothing checks the shape of the API that [0039](decisions/0039-what-1-0-promises.md) promises, only its names. Nothing checks the tests and invariants themselves beyond the bugs planted by hand ([0040](decisions/0040-planted-bugs-are-found-by-what-they-break.md)). And nobody has watched a coding agent, which is how most people will use the package now, try to use Troupe from npm alone. This milestone adds no runtime features. Open questions answered in spec review on 2026-11-28.

## Outcome

Three checks, each one a reviewer can run:

- **The API's shape.** A report of every public declaration, per entry point, committed to the repo. CI fails when the built package's declarations differ from it, so a changed signature is a deliberate, reviewed commit and never an accident in a minor version.
- **Mutation testing,** on the code Rehearsal trusts and the code it reaches least: the built-in invariants, and the local actor core. Every mutant that survives is killed by a stronger test or written down as equivalent, with a reason.
- **Audition:** coding agents that have never seen Troupe get the npm package and nothing else, and a handful of real tasks. Each solution is checked by a test the agent never sees. What they get wrong becomes TSDoc examples, warnings where a mistake happens, and a guide written for agents, and a second Audition shows whether that helped.

On the way, Rehearsal's most complex functions are split up, and lint holds every function in `src/` to a complexity limit.

**Demo at the end:**

```bash
npm run mutate
```

prints a score per file for the invariants and the actor core, and `docs/decisions/data/` holds the run. `docs/api/` holds the API report, and its diff is in every commit that changes the API. The Audition record has a table of tasks, runs before and after, and what the agents got wrong.

## Scope

In scope:

- **An API report** of each entry point's public declarations, built from `dist/`, committed, and checked in CI
- **Mutation testing** with Stryker on `src/rehearsal/invariants.ts` and the actor core: `cell.ts`, `dispatcher.ts`, `supervision.ts`, `timers.ts` and `ask.ts`. Not in CI on every push
- **Splitting Rehearsal's complex functions,** with a lint rule that holds the limit, and proof that a seed still draws the same plan
- **Audition:** tasks, hidden checks, a way to run them in a clean folder, two rounds, and the fixes between them
- **A guide for agents**, `llms.txt`, on the site and in the package, with code that's typechecked and run like the README's
- **A release,** 1.0.1 or 1.1.0, as the changelog says, after your approval of the tag

Out of scope:

- New runtime features. Fixes that Audition shows are needed in the API, such as a clearer error, are in scope. A new feature it suggests goes in Open questions for a later milestone
- Mutation testing on the cluster, persistence or Rehearsal's simulation. Rehearsal's seeds test those, and a mutation run across them would take hours
- Property tests with a library such as fast-check. Rehearsal's seeds and the seeded loops in the unit tests already test properties over random inputs
- Rehearsal in Backstage, and milestone 5's other stretch goals
- A cluster with nodes on two versions. See Stretch goals

## Design

### The API report

[API Extractor](https://api-extractor.com) writes one `.api.md` per entry point, from `dist/`'s declarations, into `docs/api/`. It bundles TypeScript 6.0.3, the version this repo uses. Twelve entry points means twelve configs, and they're generated from the same list `test/package.test.ts` uses, so a new entry point can't be missed.

`npm run api` rewrites the reports. `check:package` runs API Extractor in its checking mode, which fails when a report differs from the build. CI already runs `check:package` after `build`.

A report changes only in a commit that means to change the API. A line removed or changed outside a major version needs a reason in the changelog, which AGENTS.md says. The report doesn't judge whether a change is compatible, since a widened parameter is fine and a narrowed one isn't. The diff puts the question in front of the reviewer.

API Extractor's other checks, such as missing TSDoc or a type used but not exported, overlap `test/tsdoc.test.ts` and `check-pack.ts`. Turn on the ones that catch something those miss, and record which in the record.

### Mutation testing

Stryker, with its Vitest runner, mutates one file at a time and runs only the tests that cover each mutant. Two targets:

- **The invariants.** A mutant that survives here is an invariant that would pass a run it should fail, and that's the worst kind of bug Rehearsal can have. The tests are `test/rehearsal/invariants.test.ts`, which has each invariant passing and failing, and `plants.test.ts`, which replays each planted bug's hunt.
- **The actor core.** Rehearsal reaches it only through festival night. Restart limits, backoff, timer generations, ask timeouts and the order of the system queue rest on unit tests. AGENTS.md's rule to break each key behaviour by hand covers what a task's author thought of. Stryker covers the rest.

`npm run mutate` runs both and writes the report to `mutation/` (ignored). A recorded run's scores go in `docs/decisions/data/`. Not every survivor is a weak test. Some mutants can't change behaviour, such as a `<` that becomes `<=` where the two values can never be equal. Each survivor is either killed by a new or stronger test, or listed in the record as equivalent, with why.

It doesn't run in CI on every push, since it would take longer than the rest of CI together. A `workflow_dispatch` job runs it on demand.

### Splitting Rehearsal's complex functions

ESLint's `complexity` rule, at 15, flags no function in the actor core, and in remoting, membership and sharding only option checkers. It flags eighteen functions in all, fifteen of them in Rehearsal. The worst are `drawPlan` (51), `recovers` (42), `checkFault` (40), `orderPerPair` (37) and `decodeReplay` (30).

The invariants are what a reader has to trust, so they should be the easiest code in the repo to read. Split each into named steps. Option checkers are long lists of independent checks, so make them table-driven or split them by group. Then turn the rule on for `src/` at 15.

The one thing that mustn't change is what a seed draws. Splitting `drawPlan` could reorder its draws from the plan stream, and then every seed would draw a different plan, and the recorded runs and found bugs would no longer match. So a test hashes the plans that seeds 1 to 10,000 draw in both modes, and the hash is recorded before the split starts. Splitting changes no history either, which `plants.test.ts`, `found.test.ts` and `rehearsal-data.test.ts` already check.

Do this after mutation testing, so the invariants' tests are as strong as they'll get before their code moves.

### Audition

An audition is a task, a hidden check, and an agent with nothing but the package.

- **Tasks,** in `audition/tasks/`, each a prompt written as a user would ask, with no hints from inside the repo. Five or six, covering what users do:
  1. A worker supervised with backoff, tested on virtual time with the testkit
  2. Two actors that ask each other, which tests the pitfall of awaiting an `ask` inside `receive`
  3. A persistent shopping cart with snapshots, recovered after a restart, and a projection of it
  4. A sharded counter on three nodes of an in-memory cluster
  5. Rehearsing that counter with an invariant of its own, and replaying a failure
  6. Backstage on a running system, served from Node
- **Checks,** in `audition/checks/`, each a test of the solution's behaviour, not its code: the restarts happened on time, nothing deadlocked, the cart recovered, the counter's count survives a kill, the invariant fails a run where it should. Agents never see these.
- **A clean folder** for each run, outside the repo, with the package installed from a tarball of the build and nothing else: no repo, no AGENTS.md, no decision records. What an agent learns, it learns from the README, the `.d.ts` files and their TSDoc, and errors, as a user's agent would.
- **What's recorded** for each run: whether the check passed, how many tries and corrections the agent needed, which files it read, and each mistake it made and where it went wrong. The transcripts go in `audition/runs/` (ignored), and a summary goes in the record.

Each task runs three times per round, since agents don't do the same thing twice. Round one is on 1.0.0 as published. Round two is after the fixes.

**The fixes** come from what round one finds, not from guesses. A mistake made in more than one run gets a fix, at the place the agent was when it went wrong:

- an `@example` in the TSDoc of the function it was calling (`src/` has three today);
- a warning in the TSDoc of the function where the pitfall is, not only in the README's Pitfalls section;
- a clearer error message, if it threw and the agent misread it;
- the guide for agents, for what it needed to know before it started.

### A guide for agents

`llms.txt` is a plain text file, in the [llms.txt](https://llmstxt.org) convention, that gives an agent Troupe's model in one read: actors as state and a reducer, one message at a time, supervision, `tell` and `ask`, the testkit and virtual time, the entry points, and the pitfalls. It links to the README's sections for the rest. The site serves it at `troupe.kylewillett.com/llms.txt`, and the package ships it at its root. Its code blocks are typechecked and run like the README's Rehearsal section, by the same test.

What it says comes from Audition's round one, so it's written last, in T5.

## Tasks

Do these in order. Each one ends with passing tests.

| Task | Status | Commit |
| --- | --- | --- |
| T1. The API report | Done | 70a3e63 |
| T2. Mutation testing | Done | a245e07 |
| T3. Splitting Rehearsal's complex functions | Done | db8c633 |
| T4. Audition, round one | Done | 0920478 |
| T5. The fixes, the guide for agents, and round two | Done | 541be7b |
| T6. Release | Done | 9429f23 |

### T1. The API report

Write [0046](#decision-records).

- API Extractor configs for the twelve entry points, generated from one list, and `npm run api`
- `docs/api/`, with a report per entry point
- `check:package` checks the reports, and AGENTS.md says when a report may change

**Done when:**

- [x] Each of the twelve entry points has a report in `docs/api/`, and a test fails if an entry point on `test/package.test.ts`'s list has no config
- [x] Making an optional field required, changing a parameter's type, or removing an export makes `check:package` fail, and each is shown failing once
- [x] Changing only a TSDoc comment's wording doesn't fail it, or the record says why it does
- [x] CI runs the check

### T2. Mutation testing

Write [0047](#decision-records).

- Stryker with its Vitest runner, on `src/rehearsal/invariants.ts` and the actor core, and `npm run mutate`
- A `workflow_dispatch` job that runs it
- Tests that kill the survivors

**Done when:**

- [x] `npm run mutate` runs both targets and prints a score per file
- [x] Every surviving mutant is killed by a new or stronger test, or listed in 0047 as equivalent, with why
- [x] The final run's scores are in `docs/decisions/data/`, and 0047's Evidence has the scores before and after
- [x] The job runs in CI on demand, and passed once

### T3. Splitting Rehearsal's complex functions

- A test that hashes the plans seeds 1 to 10,000 draw, in both modes, recorded before the split
- `drawPlan`, `checkFault`, `checkFaults`, the invariants, `decodeReplay` and the rest under the limit
- ESLint's `complexity` rule on `src/`

**Done when:**

- [x] Lint fails on a function in `src/` over a complexity of 15, and none is over it
- [x] Seeds 1 to 10,000 draw byte-identical plans, in both modes, before and after
- [x] The planted bugs' hunts, the found bugs' plans and the recorded runs replay unchanged
- [x] A mutation run on the split invariants scores no lower than T2's

Outside `src/`, 15 functions in the demo, Backstage's UI, the scripts, the examples and the bench are over 15 too. The rule stays on `src/`, the package, as the spec says, and they're left as they are.

### T4. Audition, round one

Write [0048](#decision-records), with round one's results.

- The tasks, the checks, and the way to run a task in a clean folder
- Three runs of each task on 1.0.0 as published

**Done when:**

- [x] Each check passes on a reference solution and fails on a broken one, such as a cart that forgets its snapshot
- [x] A run's folder holds the package and nothing from the repo, and a test shows it
- [x] Round one's results are in 0048: each task's passes, tries and mistakes, and the mistakes made in more than one run

Every run passed its check, so round one's findings are its mistakes, not its failures: seventeen made in more than one run, which T5 fixes. The harness needed two fixes on the way, both in 0048. Its sandbox couldn't bind a port, so task 6 was run again, and runs at the same time shared Claude Code's temp folder, so task 6's Haiku runs were run again one at a time, which is now the default. Round two should also let a run read its own saved long outputs, which the sandbox's home-folder deny blocks, though no round one agent tried.

### T5. The fixes, the guide for agents, and round two

- A fix for each mistake made in more than one run, where the agent went wrong
- `llms.txt`, on the site and in the package, with its code typechecked and run
- Round two, three runs of each task, on the fixed build

**Done when:**

- [x] Each mistake 0048 lists has a fix, or a reason it doesn't
- [x] `llms.txt` is in the tarball and in the site's build, and `test/readme.test.ts` typechecks and runs its code
- [x] Round two's results are in 0048, beside round one's, and 0048 says what helped and what didn't
- [x] The write-up cites 0046, 0047 and 0048

Round two ran on 9eb1bc9, the fixes and `llms.txt` committed first so the record could name the build. Every run read `llms.txt`, and of round one's seventeen mistakes, fourteen weren't made again. Three were: an awaited ask, in two runs that read the warning and chose it; `any` in one test helper; and the compiled JS, read in five runs, a grep or two each. Round two's own mistakes in more than one run were fixed after it, in the same places, and no round has tested those. Task 6 got slower, since the guide had no system on real time, which it now has. 0048 has the rest, and what a round three's harness needs.

### T6. Release

- The changelog, and the version: 1.1.1 if nothing was added to the API, 1.2.0 if something was. 1.1.0 went out beside this milestone, for Steadfast ([0049](decisions/0049-a-scenario-can-declare-faults-and-history-entries-of-its-own.md))
- Tag, publish and smoke from npm, after your approval of the tag
- Deploy the site, for `llms.txt` and the write-up

**Done when:**

- [x] The changelog lists every change, and any line removed or changed in an API report has a reason
- [x] After your approval in chat, the version is tagged and published with provenance, and the smoke script works from npm on Node 22, 24 and 26
- [x] `troupe.kylewillett.com/llms.txt` is live

1.2.0 went out from 9429f23 on 2026-11-29, a minor for 0050's `SetupContext.scheduler` and `Violation.expected`. The API reports only gained lines since 1.1.0, so the changelog had no removed or changed line to give a reason for. The release workflow published it with provenance, and the smoke script passed from npm on Node 22, 24 and 26. The deploy's `llms.txt` matched the repo's byte for byte.

## Stretch goals

Only after T6, and only if the milestone is otherwise done.

- **Two versions in one cluster.** 0039 promises the wire protocol across a major version, but no test runs nodes on two versions together. A multi-process test that runs 1.0.0 from npm beside the current build, through a rolling restart, would check it.

  Done ([0051](decisions/0051-two-versions-in-one-cluster.md)): `test/multiprocess/versions.test.ts` rolls festival night from 1.0.0 to the current build and back, a node at a time, with a kill while the cluster is mixed. It found no break between the versions. It did find a graceful leave losing asks on one version as well as two, which is the edge `Cluster.leave` documents, so the test allows exactly that edge and nothing else.
- **Mutation testing on `plan.ts` and `shrink.ts`,** if T2's run time leaves room.
- **Audition in CI,** if a round costs little enough to run on each release.

## Definition of done

- [x] T1 to T6 are complete.
- [x] `npm run lint`, `typecheck`, `test`, `test:integration`, `coverage`, `build` and `check:package` all pass, locally and in CI, and so do the Playwright, `test:cluster`, `cluster-docker` and Rehearsal jobs.
- [x] Line coverage is at least 90% for `src/`.
- [x] There are no runtime dependencies, and no peer dependencies.
- [x] Everything outside `src/node/` builds with no Node types and imports no Node built-ins.
- [x] The API report, the mutation scores and both Audition rounds are in the repo.
- [x] The release is on npm with provenance, and `llms.txt` is live on the site.

## Decision records

The tasks add these records, as Proposed, and accept them once their tests pass. Read [0005](decisions/0005-one-package-with-subpaths.md), [0039](decisions/0039-what-1-0-promises.md) and [0040](decisions/0040-planted-bugs-are-found-by-what-they-break.md) first, since these build on them.

| # | Decision | Task |
| --- | --- | --- |
| 0046 | The public API's shape is a committed report, checked in CI, and a change to it is a reviewed commit | T1 |
| 0047 | Mutation testing covers the invariants and the actor core, where Rehearsal reaches least, and runs on demand, not on every push | T2 |
| 0048 | Audition: what agents with only the package got wrong, what was fixed, and whether it helped | T4, T5 |

## Open questions

1. **The API report's tool.** Options: API Extractor, as above; or a script of our own on the TypeScript compiler API, which prints each export's declaration. Recommendation: API Extractor. It's what reviewers know, its `.api.md` reads well in a diff, and it bundles the TypeScript this repo uses. Its cost is twelve configs, generated from one list. A script of our own is the fallback if it can't read something in `dist/`.

   *Answer (spec review, 2026-11-28): API Extractor.*

2. **How an audition runs.** Options: a script, `scripts/audition.ts`, that runs `claude -p` once per task in a clean folder, with tools limited to that folder; or subagents from a Claude Code session, told to stay in the folder. Recommendation: the script. Only a separate process in a folder outside the repo makes sure an agent learns nothing from the repo, and it makes a round repeatable. It uses your Claude login, and a round is eighteen agent runs, so it never runs in CI.

   *Answer (spec review, 2026-11-28): the script, `scripts/audition.ts`, running `claude -p` in a clean folder outside the repo, never in CI.*

3. **Which model auditions.** Options: the current default; or two, a large model and a small one. Recommendation: two, Sonnet 5.5 and Haiku 5.5, three runs each per task. A small model stumbles where a large one copes, and it shows the docs' gaps sooner. That makes a round thirty-six runs.

   *Answer (spec review, 2026-11-28): two, Sonnet 5.5 and Haiku 5.5, three runs each per task.*

4. **Where the guide for agents lives.** Options: `llms.txt` on the site and in the package, as above; a section of the README; or an AGENTS-style file in the package. Recommendation: `llms.txt`. It's the convention agents and their tools look for, and a separate file can be written for an agent without making the README worse for people. A file named AGENTS.md in the package would be confused with the repo's own.


   *Answer (spec review, 2026-11-28): `llms.txt`, on the site and in the package.*

5. **Features Audition suggested, for a later milestone** (T4, 0048). Every run of task 4 wrote its own loop to drive three systems on one `ManualScheduler`, since `settle` and `advance` watch only the kit's own system: a helper in `/testkit` that drives several would remove that. And one run lost asks sent the moment a graceful leave resolved, which the node that left would have handed off: a region could reroute a message for a holder that left gracefully, rather than drop it. T5 documents both as they are.

   *The second is done, after the milestone ([0052](decisions/0052-a-leaving-region-says-farewell.md)): a leaving region says farewell, and sends back what reaches it until its peers have answered. The helper for several systems is still open.*