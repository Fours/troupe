# 0056. Settle's cap is a test kit option, and its error says whether work was still running

- **Status:** Accepted
- **Date:** 2026-12-07
- **Milestone:** After 6, for Steadfast's milestone 7

## Context

`settle` lets one real event-loop turn pass per tick, so async work can arrive, and gives up after 1,000 ticks with `SettleTimeoutError` ([0003](0003-injected-scheduler-and-random.md)). The cap is how a hang fails instead of spinning: an actor awaiting a promise that never settles. But each async hop takes a tick, and a long run of them reaches the cap too. Steadfast's Audition, round three, ran a 500-step agent run under one `kit.settle()`. Each step pipes a model call with a signal ([0038](0038-a-pipe-with-a-signal-ends-on-the-scheduler.md)), so no actor counts as busy, and one settle got about 250 steps in before it threw: "0 actor(s) still busy after 1000 ticks; is one awaiting a promise that never settles?". All six of the round's runs hit it. Two read the message as the cap misfiring, and four read Troupe's `dist/` to find out what it meant. The run was making progress the whole time, and settling again would have finished it. The message gave no hint of that, and nothing let a test raise the cap.

## Decision

- `TestKitOptions.settleTicks` sets the cap: how many ticks one `settle`, including each one inside `advance`, runs before it throws. Default 1,000, as before. It must be a positive integer, checked by `createTestKit`.
- `SettleTimeoutError`'s message says what was still running: the busy actors, and the pipes with a signal still pending when there are any. It then tells the two endings apart by whether work ran after the first tick and within the last 10:
  - **Still running:** "nothing looks stuck: a long run of async steps outlasts one settle. Call settle again until it returns, or raise createTestKit's settleTicks".
  - **Stuck:** "nothing ran in the last 10", with the hint as before: a pending ask that only times out, or a promise that never settles.

A stuck actor runs nothing after the tick that started it, and a run that's making progress runs work on nearly every tick, so 10 ticks tells them apart with room to spare.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Count only ticks in which nothing ran | Long runs would just finish, but an actor that pipes to itself forever would spin until the test runner's timeout, which says nothing about why. The cap is what turns a loop like that into an error |
| `settle({ maxTicks })` on each call | `advance` settles after each due time, so it would need the option too. A test that runs long work sets it once for the kit |
| A higher default | It only moves the cliff, and makes every real hang take longer to report. Each tick is about a millisecond of real time |
| Only the message | It tells a test to settle again, but a test that knows its run is long still needs a loop to do it |

## Evidence

**2026-12-07:** `test/testkit/kit.test.ts`:

- "says a run that is still making progress is not stuck, and settles on again": an actor pipes a settled promise to itself with a signal 1,100 times, as Steadfast's steps do. One settle throws with 0 actors busy, 1 pipe pending and "nothing looks stuck". Settling again finishes the chain.
- "runs as many ticks as settleTicks gives it, in settle and in advance": with `settleTicks: 1_200`, one settle finishes the same chain, and with 20, `advance` throws after 20 ticks.
- "throws SettleTimeoutError when an actor awaits a promise that never settles", and "says a hang is stuck under a small settleTicks too": a hang says "nothing ran in the last 10", with 1,000 ticks and with 3.
- "rejects settleTicks that is not a positive integer": 0, -1, 1.5, NaN and Infinity.

Broken on purpose: always calling the run stuck fails the first two tests. Dropping the rule that work must have run after the first tick fails the small-cap hang. Ignoring the option fails three.

## Consequences

- A test of a long run sets `settleTicks` once, or settles again on the error. Steadfast's guide does the latter, which works on 1.5 too.
- The message is no longer the one 1.5 printed. A test that matched it exactly needs updating, though the error's class and name are the same.
- The API report for `/testkit` gains one line: the option.
- Classifying by the last 10 ticks is a heuristic. Work that runs less often than once in 10 ticks reads as stuck, which is what the old message said of everything.
