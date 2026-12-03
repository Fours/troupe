# 0055. A scenario can give the version of the code under test, and a replay line records it beside Troupe's

- **Status:** Accepted
- **Date:** 2026-12-03
- **Milestone:** After 6, for Steadfast's milestone 6

## Context

A replay line records the Troupe version that printed it, and `replay` names both versions when a line from another one doesn't reproduce, since any fix to the cluster changes what a seed's run does ([0039](0039-what-1-0-promises.md)). A library built on Rehearsal has the same problem one level up. Steadfast's `rehearseRun` is a Troupe scenario whose nodes run Steadfast's agent runs, so a fix to Steadfast changes a seed's run as surely as a fix to Troupe does. Its lines carried only Troupe's version, so a line from Steadfast 1.0.0 that didn't reproduce on 1.0.1, on the same Troupe, was blamed on non-determinism. Steadfast's milestone 6 promises its lines within one version of Steadfast, as Troupe's are, and needs its own version in the line to keep that promise honestly.

The line's decoder refuses a key it doesn't know, so a library can't add one of its own, and a line is opaque on purpose: users pass it back to `replay` as it was printed.

## Decision

`ScenarioOptions.version` is an optional version of the code under test, a non-empty string. The scenario exposes it as `Scenario.version`. Every replay line the scenario prints, from `run` and from `rehearse`'s shrinking, records it as `scenarioVersion`, before Troupe's own `version`. `replay` calls a line's run non-deterministic only when both versions match the scenario's. Otherwise its message names both pairs: Troupe's, and the scenario's, or "no version" on either side that had none. A scenario with no version, and a line with none, read exactly as before, with the same message.

## Alternatives considered

| Option | Why not |
| --- | --- |
| The library wraps the line in its own encoding | Users replay with Troupe's `replay`, and a wrapped line isn't one it takes. The library would need its own `replay`, and every tool that prints or takes lines would need to know which kind it has |
| A free-form `meta` object in the line | Nothing but the version has a use yet, and a version is what `replay`'s message needs to name. An object would be a second, untyped way to put data in a line |
| A line refused on another scenario version | As 0039 found for Troupe's own: most lines still reproduce on a nearby version, and a refusal would throw away a library's recorded hunts after every release |

## Evidence

**2026-12-03:** `test/rehearsal/rehearse.test.ts`, "records the scenario's version, and names both when a line from another doesn't reproduce": a scenario at `1.0.0` prints lines whose `scenarioVersion` is `1.0.0`, just before `version`, and one with no version prints none. A line from `1.0.0` that doesn't reproduce on `1.0.1` names both pairs, as does a line with no scenario version on a scenario with one, and the other way round. On the same versions the message still blames non-determinism, and a line from another version that reproduces just says so. "Refuses a scenario version that isn't a non-empty string" covers the checks. Leaving `scenarioVersion` out of the encoding fails the first test.

## Consequences

- A library on Rehearsal passes its own version, and its users' lines from one release say so on the next. Steadfast's `rehearseRun` passes Steadfast's.
- The line's keys grow by one. A Troupe before 1.5.0 refuses a line that has it, as any older version refuses a key from a newer one.
- The API report for `/rehearsal` gains two lines: the option, and the field on `Scenario`. The line itself is opaque, so its new key is in no report.
