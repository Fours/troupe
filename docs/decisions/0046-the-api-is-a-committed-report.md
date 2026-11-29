# 0046. The public API's shape is a committed report, checked in CI, and a change to it is a reviewed commit

- **Status:** Accepted
- **Date:** 2026-11-28
- **Milestone:** 6

## Context

[0039](0039-what-1-0-promises.md) promises each entry point's exports, and `test/package.test.ts` checks their names. Nothing checks their shape. A field made required, a parameter narrowed or a return type changed keeps every name and passes every test that doesn't happen to call it that way, so it could ship in a minor version without anyone deciding to. The shape is what a user's code compiles against, so a change to it should be a commit someone means, with the change in front of the reviewer.

## Decision

Each of the twelve entry points has a report of its public declarations in `docs/api/`, built from `dist/`, and committed. `npm run api` builds the package and rewrites them. `check:package`, which CI runs after `build` on Node 22, 24 and 26, runs `node scripts/api.ts --check`, which fails with a diff when a report differs from the build.

- **The tool is [API Extractor](https://api-extractor.com)** 7.60.2, pinned, which bundles TypeScript 6.0.3, the version this repo builds with. Its `.api.md` is the format reviewers know, one declaration per block, sorted, without comments, so it diffs well.
- **One list, no config files.** `scripts/entry-points.ts` lists the entry points: each one's specifier, subpath, declarations, source, report and runtime. `scripts/api.ts` builds each one's API Extractor config from it in memory, `test/package.test.ts` and `test/tsdoc.test.ts` read the same list, and `test/api.test.ts` checks it against `package.json`'s exports. An entry point can't be added to one without the others. The runtime says what the declarations may name: nothing beyond ES2023 for most, Node's types for `src/node/`'s three, and the DOM for `/backstage/ui`, whose `mountBackstage` takes an `Element`.
- **A "Not exported" section.** API Extractor reports each declaration an entry point exports, and leaves out any it names but doesn't export, with only a warning. Some of those are another entry point's exports, such as `ActorRef` in `/persistence`. Others are exported by none: `Timestamped`, which every `SystemEvent` is built from, `DeadLetterReason`, `/backstage`'s `Wire`, the seven functions behind `invariants`, whose signatures appeared nowhere else, and the interfaces `TestProbe`'s internal constructor takes. A change to any of them would change what users compile against and no report. So `scripts/api.ts` adds a section to each report: a line naming the entry point that exports each of the first kind, and the full declaration, without comments, of each of the second, following what those declarations name in turn. API Extractor's own warnings for them stay out of the report, since they carry the machine's absolute paths, and a report written locally would never match CI's.
- **Which of API Extractor's checks are on.** Every check is an error unless it's turned off here. Three were found doing something the existing tests miss, and stay on:
  - `ae-unresolved-link` found `/backstage`'s `{@link SystemEvent}`, a type that entry point doesn't export, so the link went nowhere. It's now plain text naming the main entry point.
  - `ae-undocumented` found that `StandardSchemaV1`'s namespace had no comment. `test/tsdoc.test.ts` sees the merged symbol, whose interface half has one, and passed it.
  - Compiler errors in the declarations, under the entry point's runtime, which would also catch a core declaration naming a Node type.

  Turned off: `ae-missing-release-tag`, since Troupe doesn't use release tags and everything an entry point exports is public; `ae-forgotten-export`, which the section above replaces; and TSDoc's syntax checks. Those flag 46 places in 13 files: `@param opts.name`, the JSDoc way to document an option, which TSDoc rejects; `{` and `>` in prose and in examples; and no hyphen after a `@param` name. Nothing renders the TSDoc through TSDoc's parser, and editors read these comments as written, so rewriting them would make them worse to read for no reader.
- **When a report may change.** Only in a commit that means to change the API, with the reports regenerated in that commit. A line removed or changed in a report outside a major version needs a reason in the changelog. Not every changed line is a break, since a widened parameter is fine and a narrowed one isn't, so the report doesn't judge compatibility: the diff puts the question to the reviewer. A changed TSDoc comment changes no report, since reports carry no comments.

## Alternatives considered

| Option | Why not |
| --- | --- |
| A script of our own on the TypeScript compiler API, printing each export's declaration | It would need its own rules for sorting, for printing classes and namespaces, and for what's reachable, where API Extractor has years of them. It stays the fallback if API Extractor can't read something in `dist/`; it read all twelve. |
| Twelve committed `api-extractor.json` files, one per entry point | They'd be generated from the list anyway, and a committed copy can drift from it. Configs built in memory from the list can't. |
| API Extractor's report as it is, without the "Not exported" section | Three declarations everyone's `SystemEvent` and `invariants` depend on would change no report. |
| Exporting the types the section prints, such as `DeadLetterReason` and `Timestamped` | That adds names to 0039's lists, a new feature this milestone doesn't need, and the section shows their shape either way. Exporting `DeadLetterReason` may still be worth it; it goes to a later milestone's open questions if a user asks for it. |
| A compatibility checker that tells breaking changes from additions | Judging that well means modelling assignability across versions, and what's breaking for a parameter is the opposite of what's breaking for a return type. A reviewer reading a small diff does it better, and 0039's changelog rule makes them write the reason down. |

## Evidence

- **Every entry point has a report:** `docs/api/` holds twelve, 1,890 lines in all, `rehearsal.api.md` the largest at 564. `test/api.test.ts` checks that the list in `scripts/entry-points.ts` is exactly `package.json`'s exports, in its order, with the same declarations, and that each entry point has a config API Extractor accepts and a committed report. `test/package.test.ts` checks that its export lists cover exactly the same entry points. Removing `/rehearsal` from the list failed both.
- **A changed shape fails the check:** `test/api.test.ts` builds the core into a folder of its own, edits its declarations as a change to `src/` would, and runs the check against the committed `troupe.api.md`. It fails, with the lines in the diff, when `ActorSystemOptions.askTimeoutMs` becomes required, when `ActorRef.tell`'s parameter becomes `M | string`, when `consoleLogger` is no longer exported, and when `Timestamped`'s `at` is renamed, which only the "Not exported" section shows. With the section turned off, the last case and the unchanged build both failed.
- **A changed comment doesn't:** rewording `ActorRef`'s TSDoc passes the check, in the same test.
- **CI runs it:** `check:package` runs `node scripts/api.ts --check` after `build` in CI's `check` job, on each Node line, and in the release workflow's publish job before `npm publish`.
- **Speed:** `node scripts/api.ts --check` takes 2.1 s for all twelve, on an Apple M5 Pro with Node 26.12.1, so `check:package` stays quick.

## Consequences

- A commit that changes the API shows it twice, in `src/` and in `docs/api/`, and AGENTS.md says the second needs a changelog reason when a line goes or changes outside a major version.
- The report names declarations that aren't exported, so renaming an internal helper type that the API reaches, such as `Timestamped`, changes a report. That's deliberate: the name is in what users' editors show.
- API Extractor is a dev dependency, pinned to the version that bundles this repo's TypeScript. When TypeScript moves, API Extractor moves with it, and the reports may change in format without the API changing; that commit says so.
