# 0049. A scenario can declare faults and history entries of its own, which Rehearsal draws, shrinks and replays with its own

- **Status:** Accepted
- **Date:** 2026-11-29
- **Milestone:** 6

## Context

Rehearsal faults only what Troupe simulates: nodes, the network, the database and clocks. An actor that calls something outside, such as an HTTP API, a payment provider or a model, fails in ways Rehearsal can't inject: a rate limit, an overload, a call that hangs, a stream cut off. Steadfast, a runtime for durable AI agents built on Troupe, rehearses agent runs whose steps call models and tools, and needs those faults in the same plan as Rehearsal's (Steadfast's milestone 4, task T1 and open question 1). A scenario could draw them from a node's random, and a run would still replay from its seed. But shrinking edits only the plan, so a failure caused by one rate limit would be reported with every rate limit the seed drew, and the replay line would carry none of them.

Its invariants also need to know what happened outside the journal: when each model call began, and when a tool's effect happened. A run's history holds only Rehearsal's own entries.

And Steadfast's scenario has one node. A node fault never left a scenario with no host free of one ([0034](0034-a-run-is-a-seed-and-a-plan.md)), so on one host `nodes: true` drew no kill, pause, leave, drift or cut at all, and said nothing.

## Decision

- **A scenario declares kinds of fault of its own,** as `faults.own`, a map from a kind's name to `{ nodes, weight, lastingMs, draw }`. `nodes` lists where it can land, by default every host. `weight` is how many times as often as one built-in kind it's picked, by default 1. `lastingMs` is the range its length is drawn from, by default the scenario's. `draw(chance)` gives its payload, a JSON value, from the plan stream. A name can't be a built-in kind's, and every option is checked when the scenario is made.
- **In a plan, one is `{ at, own, node, ms, data }`:** its start, its kind's name, its node, its length and its payload if it has one. It's plain JSON like every other fault, so it prints, edits, shrinks and travels in the replay line with no change to either. `checkPlan` checks one against the kinds the scenario declared, and its node against that kind's `nodes`.
- **Own kinds are drawn beside the built-in ones.** Each is one more entry in the plan stream's pick, `weight` times over, and draws its node, then its length, then its payload, in that order. `only` still names built-in kinds alone, and an own kind is drawn whenever it's declared. A scenario that declares none draws exactly the plans it did before.
- **Shrinking treats them as any fault with a length:** removed, halved and moved later. Their payload is never edited.
- **A node hears its own faults through `SetupContext.faults`.** `active()` gives those under way on the node at that moment, in plan order. `on(listener)` calls the listener as each begins or ends there, on the incarnation's clock, so a paused node hears it when it wakes and a killed one never does. It returns a function that stops listening. A fault outlives a kill, as a provider's outage would: a node that starts again during one finds it in `active()` and hears it end. A listener that throws is logged at `error` on the incarnation's logger, and the run carries on.
- **Code on a node adds entries of its own to the history** with `SetupContext.note(name, data)`. The entry is `{ kind: 'note', time, node, inc, name, data }`, at simulation time, in order with the rest, and invariants see it like any other. One fixed `kind` with a free `name` keeps a `switch` over `kind` narrowing. `data` must be a JSON value, checked and copied when it's passed in. A note from an incarnation that has ended is dropped, since a dead process can't write.
- **A node fault can land on the only host.** The rule that a host stays free of node faults exists so a cluster always has somewhere to run. With one host there's nowhere else to run, and a scenario of one node rehearses what a restart does to it.
- This is a minor version: `Fault`, `HistoryEntry` and their kinds are open unions that a minor can add to ([0039](0039-what-1-0-promises.md)), and a seed's plan is promised within one version only. Only one-host scenarios with node faults draw different plans.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Own faults drawn from a node's random, with no change to Rehearsal | Runs replay, but a failure can't shrink to the fault that caused it, and the replay line holds none of them. |
| A harness of the scenario's own beside Rehearsal | Copies Rehearsal's kills, disks, shrinking and replay lines. |
| `only` names own kinds too | Its type would widen from `FaultKind` to any string, and an own kind is declared on purpose, so there's nothing to turn off. A scenario that wants only its own faults turns on no groups. |
| A history entry `kind` of the scenario's choosing | `kind` stops narrowing: a `switch` over it can no longer tell a built-in entry from an own one by its type. |
| Listeners called on the simulation clock, at once | A paused or killed node would act while its process can't, which no real process does. |
| An option to allow node faults on the last host | A one-host scenario with `nodes: true` has no use for the old rule, and silently drew nothing under it. |

## Evidence

`test/rehearsal/own.test.ts`, 41 tests:

- **Plans without own kinds are unchanged.** The FNV-1a hash of seeds 1 to 200's plans for `plan.test.ts`'s cluster, with every group of faults on, is `3345287815` on the code before this change and after it, and an empty `own` draws the same plans.
- **Drawing.** Over 100 seeds, two own kinds are both drawn, each on its `nodes`, its length from its `lastingMs` unless cut short at the quiet tail, its payload from `draw`, and the same from a seed every time. A weight of 10 draws more than twice as many as a weight of 1. An own kind on a spare isn't drawn before the spare joins. A `draw` that returns a `Date` throws.
- **Checks.** Fourteen bad declarations throw when the scenario is made, and seven bad own faults in a given plan throw before the run starts, among them a node the kind can't land on.
- **Hearing them.** A node hears each begin and end at the time it happens, with `active()` right at each. A fault that begins while the node is paused is heard when it wakes. Across a kill, the first incarnation hears the begin, the second finds the fault in `active()` as it starts and hears the end, and a note from the dead incarnation is dropped. A listener that throws is logged at `error`, and the others still hear.
- **Shrinking and replay.** On a one-node scenario with node faults, disk faults and two own kinds, `rehearse` shrinks the first failure of an invariant that reads only notes to one fault, the `bad` one, 1 ms long, and its line reproduces it. Five seeds give the same history byte for byte, run twice and from their replay lines.
- **One host.** A one-node scenario with no shards draws kills, pauses, leaves, drifts and cuts on its only host, and ten seeds run through them, each stop followed by a start, with the journal kept.
- **Broken to prove the tests fail:** the one-host rule restored, listeners called on the simulation clock at once, own faults forgotten at a kill, replay lines without own faults, note data not copied, notes from an ended incarnation kept, own kinds picked before the built-in ones, and `checkPlan` ignoring a kind's nodes. Each fails at least one test.

## Consequences

- Rehearsal can fault anything an actor calls, not only what Troupe simulates, and a failure still shrinks to one fault and replays from one line.
- A scenario's code on a node reads its faults when it calls out, so faults of its own are only as real as the wrappers it writes around what it calls.
- Invariants can read entries of the scenario's own, which a code change can make stale like any other history. They should skip a note `name` they don't know.
- Plans for one-host scenarios with node faults change in this version, which the changelog says.
