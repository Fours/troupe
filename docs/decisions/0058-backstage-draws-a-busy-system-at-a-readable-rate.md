# 0058. Backstage shows a busy system at the rate a person can read it: message events are coalesced where frames cross, and the selected actor's panels redraw four times a second

- **Status:** Proposed
- **Date:** 2026-12-14
- **Milestone:** After 6, for Signal Box

## Context

Signal Box, a railway signalling app on a Troupe cluster, runs its railway in a Web Worker and shows one node in Backstage beside its panel. Its e2e frame test runs the page at 256× with Backstage open on the junction's interlocking. With Backstage closed, the page has no long frame even with Chromium's CPU throttled 10×. With it open, it has about 50 in 15 s at 6×, and GitHub's four-core runner sits near that edge. So the test now allows 1 frame in 100 past 50 ms (Signal Box's `e2e/frames.spec.ts`, commit 2064d5b). Signal Box had tried two cheaper crossings, drawing only the latest panel view and sending the frames as one JSON string, and neither changed anything.

At 256× the source on that node publishes about 29,500 messages a second, and every one is two frames, a `delivered` and a `processed` ([0020](0020-message-events-are-opt-in.md)). A message to an entity is delivered three times: to the region, the shard and the entity. The worker's bridge gathers a pace's frames, about every 16 ms, into one `postMessage`: about 1,020 frames and 335 KB of JSON a pace. Backstage shows very little of that. The tree shows each actor's depth, peak and the links of the last 600 ms of system time, which at 256× is about the last pace. Details shows the selected actor's last 25 messages, which change entirely every pace. Nobody can read 60 versions of a table a second.

This record measures where the page's time goes and proposes how Troupe makes it cheaper. Signal Box's rule is to raise what it needs with Troupe, not work around it, so Signal Box's code is unchanged. Every number came from a scratch copy.

## Decision

Proposed, to be built in one minor release:

- **A coalescer in `/backstage`, for whatever carries frames in batches.** `coalesceFrames(options?)` returns a function a transport calls on each batch before it sends it. The function keeps what it needs across batches. Per batch:
  - Lifecycle events, `cluster` frames and `hello`s go through as they are, in order.
  - For each actor, its last `messagesPerActor` messages (3 by default), and the one whose `delivered` left its mailbox deepest, go through whole. A kept `delivered` keeps the event that ends it, a `processed` or a `deadLetter`, even when that event comes in a later batch. So every `delivered` the UI sees still ends exactly once (0020). Peak depths survive, and the last messages are the latest.
  - For the messages it leaves out, it adds one new frame per batch, `{ type: 'omitted', actors: [{ path, delivered, ended }] }`, with counts, so the UI can show how many it didn't see.
  - A batch with no more than `messagesPerActor` messages for any actor passes through unchanged. So there's no rate to tune: coalescing bites only when a batch holds more than anyone could read.
- **Who calls it.** Signal Box's bridge calls it on each pace's frames. `serveBackstage`, which today writes one server-sent event per frame, gathers frames and writes them in batches, coalesced, and its page gets the same relief over HTTP. In the page, `useBackstage` runs it over the frames that arrive between two animation frames, before `store.apply`, so the store's work is bounded as well.
- **The protocol stays at version 2.** `omitted` is a new frame type, which a minor version may add ([0039](0039-what-1-0-promises.md)). An older UI skips it, and sees a stream with fewer messages in it, every one of them whole. A coalesced stream is still the source's stream with frames left out, which a UI already copes with, since messages that went in before it connected never appear either.
- **The UI redraws the selected actor's panels at most four times a second while they change.** Details and Timeline are memoized and get the selected actor's view at most every 250 ms, with a trailing redraw so the last change shows when the system goes quiet or pauses. A new selection or a change of phase shows at once. They share one `state` request instead of each asking. The recent-messages table shows the `omitted` counts as rows ("37 more"). The tree, which costs little, still draws every animation frame, so messages are still seen to move.

Coalescing does most of the work. Only it helps at 10×, and at 6× it removes the long frames by itself. The calmer panels finish the job at 6× and cost nothing in the protocol. If only one is built, build the coalescer.

## Alternatives considered

| Option | Why not |
| --- | --- |
| Sampling inside `backstage()`, above some rate | The source has no real-time cadence to sample on. Its clock is the system's scheduler, which at 256× runs 256 times faster than the page, so a window of system time doesn't bound what crosses per frame. A batch per microtask is too small, since a pace takes dozens of turns, and a cap per batch would still let through the cap, times the actors, times the turns. The transport knows how often it sends, so it does the coalescing |
| A `messages` request: the UI asks for summaries at its own rate | It bounds the crossing too, and requests are read-only already (0021). But it moves the store's job into the system's process, with a ring of messages and a depth history per actor, cursors so the flows aren't missed, and a round trip for every draw over HTTP. It's more change for the same effect |
| Full message events for the selected actor only | Requests aren't tied to a connection, so the source can't know what one connection has selected without a new kind of request that changes its stream. Coalescing keeps every actor's last few messages already, so a newly selected actor's table fills from the next batch |
| A cheaper crossing: one JSON string, or transferables | Signal Box measured one JSON string and it changed nothing, and the cost of either follows the bytes. Coalescing cuts the bytes by 10 |
| A cheaper store | `store.apply` and `store.view` together are about 23 ms/s at 1×, an eighth of what Backstage costs. They're not where the time goes |
| Redrawing the whole UI less often | The tree with its message flows is about 8 ms/s at 1×, and the flows are how a visitor sees messages move. Slowing it saves little and loses that |
| Signal Box coalescing in its own bridge | It works, since the prototype measured below is exactly that. But every transport, Troupe's own server included, would reimplement the rules about ends, and the UI can't show what was left out without a frame type that says so |

## Evidence

**Setup.** Apple M5 Pro, 18 cores, macOS 26.4. Chromium 159.0.8154.6, headless, through Playwright 1.65.1, at 1280×720. Signal Box at 2064d5b, in a scratch copy, built without minification, on `@kylewillett/troupe` 1.7.0. Its `/backstage/ui` was rebuilt unminified from this repository at 773c51c, whose Backstage code is 1.7.0's, so component names survive. The page ran `?seed=1&speed=256` with Backstage open on the node holding the junction and the junction's interlocking selected, measured from railway time 7:10. Each measurement is one run of 10 s: a count of animation frames and long-animation-frame entries, then a Chromium trace, summed as self time on the renderer's main thread. CPU throttling is Chromium's `Emulation.setCPUThrottlingRate`. Each variant patches the built UI file to leave one part out. The scripts, the patches and how to rerun them are in [the data's README](data/0058-backstage-load-2026-12-14/README.md), and every run is in [runs.json](data/0058-backstage-load-2026-12-14/runs.json).

**What crosses.** In 5 s: 288 messages from the worker with 294,779 frames and 96 MB of JSON. That's 147,285 `delivered` (490 bytes each as JSON), as many `processed` (162 bytes), 209 `persisted`, and 142 `state` and 69 `timeline` answers. The busiest paths are the regions: `field`'s took 48,373 deliveries, and the junction itself 11,782.

**Where the page's time goes, unthrottled.** Main-thread time per second of real time, from removing each part in turn:

| What | ms/s |
| --- | --- |
| The page with Backstage closed | 51 |
| The page with Backstage open, as 1.7.0 ships (two runs) | 219, 257 |
| Of what Backstage adds, about 190: | |
| Deserializing the frames as they cross (the trace's `SerializedScriptValueFactory::deserialize`) | 21 to 33 |
| `store.apply` and `store.view` | about 23 |
| Details and Timeline, for the selected actor: React and the browser's style, layout and paint | about 88 |
| — the recent-messages table, whose 25 rows are all new each pace | about 38 |
| — the state, drawn in both panels on every answer | about 46 |
| — the mailbox chart | about 18 |
| — asking for state and the journal on every change | about 32 |
| The tree, its message flows included | about 8 |
| Painting and compositing Backstage's DOM every frame the page draws, even with nothing in it changing | about 24 |

The four parts of Details and Timeline overlap, so they add up to more than the whole. The last row is measured with frames crossing and nothing applied, so Backstage's DOM stays as the `hello` drew it. The page's style, layout and paint is then 48 ms/s, against 19 closed and 24 with `.backstage` hidden, almost all in Paint and `PaintArtifactCompositor::Update`. Hiding any one panel takes off 1 to 8 ms/s of it, so no one panel causes it. `contain: layout paint` and `will-change: transform` on `.backstage` didn't change it. The two baseline runs differ by 38 ms/s, so a difference under about 20 is noise. A CPU profile of the baseline agrees: of Backstage's JavaScript, deserializing (counted in the page's `onmessage`) is 37 ms/s, React's reconciling 21 and committing 18, `store.apply` 14, and the components' own bodies 10.

**What makes frames long.** At 6×, frames drawn a second and long frames in 10 s, with the trace's main-thread busy time:

| Variant | Frames/s | Long frames | Busy, ms/s |
| --- | --- | --- | --- |
| Closed | 60 | 0 | 350 |
| Open, as 1.7.0 ships (two runs) | 21, 23 | 30, 16 | 885 |
| Frames cross, but the store applies none | 60 | 0 | 760 |
| The store applies every frame, React draws nothing | 60 | 0 | 889 |
| No tree | 32 | 0 | 869 |
| No message flows | 28 | 4 | 891 |
| No recent-messages table | 32 | 3 | 901 |
| State and journal asked for once per actor | 25 | 4 | 881 |
| No Details | 33 | 1 | 900 |
| No Timeline | 26 | 4 | 878 |
| No Details and no Timeline | 44 | 0 | 897 |

The main thread is saturated in every open variant. Taking a part away doesn't free time. It lets the page draw more often. With frames crossing and nothing applied, the thread is 76% busy at 6×, against 35% with Backstage closed, and deserializing is 200 ms/s of that. That's why the page is at a cliff: frames stay short until the panels' redraws no longer fit, and then a third of them are long. The panels make the frames long. The crossing takes away the room to absorb them.

**Both halves, prototyped.** Coalescing was prototyped in the copy's bridge: per pace, each actor's last 3 messages and its deepest, with ends kept across paces, and no `omitted` frame. That cut a pace's frames from about 1,020 to 113, and its JSON from 335 KB to 34 KB. The calmer panels were prototyped in the built UI: Details and Timeline memoized and given the selected actor at most every 250 ms, with no trailing redraw and no shared request. Frames a second and long frames in 10 s:

| | Unthrottled, busy ms/s | 6× | 10× |
| --- | --- | --- | --- |
| Closed | 51 | 60, 0 | 60, 0 |
| As 1.7.0 ships | 219 to 257 | 21, 30 (23, 16) | 9, 87 |
| Calmer panels | 176 | 34, 0 (34, 2) | 10, 98 |
| Coalescing | 185 | 45, 0 (46, 0) | 22, 8 |
| Both | 140 | 60, 0 (59, 0) | 32, 4 |

Repeat runs are in brackets. At 6×, either half alone removes the long frames, and both together give back every frame. At 10×, the calmer panels alone change nothing, since the crossing saturates the thread, deserializing 350 ms/s. Coalescing takes it to 54. With both, 4 frames in 10 s are still long at 10×. That's what's left of the tree drawing every frame, and of what still crosses.

**What will prove it.** Unit tests of the coalescer in `test/backstage/`: a batch under the limit passes unchanged. Each actor keeps its last N messages and its deepest. A kept `delivered`'s end comes through in a later batch, and an end whose `delivered` was left out doesn't. The `omitted` counts add up to what was left out. Lifecycle events keep their order. Store tests: the `omitted` frame's counts, and an older store skipping the frame. Unit tests of the calmer panels on the store's view, including the trailing redraw on a paused system. An e2e frame test in this repository at a rate like Signal Box's, which neither demo's 4× rush reaches today. And Signal Box's `e2e/frames.spec.ts` back to no long frame at 6×, run as this record's runs were.

## Consequences

- A busy actor's recent messages are a sample: the last few of each batch, with how many were left out between them. Below `messagesPerActor` messages per batch for every actor, nothing changes. Peaks survive, and totals stay right through the counts.
- Coalescing saves the page and the wire, not the system. The source still encodes every event as it happens ([0021](0021-backstage-only-watches.md)), since a message can change after it's sent, and the coalescer drops frames after that. Signal Box's worker keeps up at 256× already. Skipping the encoding for frames that will be dropped would need the coalescer inside the source, with a cadence the source doesn't have.
- The details panels lag the system by up to 250 ms while it's busy, and catch up when it stops.
- `serveBackstage`'s page gets fewer, larger server-sent events, which is cheaper for the browser and the socket alike.
- A transport that doesn't coalesce works as before, and so does a UI that doesn't know `omitted`.
- One cost is still unexplained. Backstage's DOM is painted and composited again every frame a busy page draws, about 24 ms/s unthrottled, even when nothing in it changes. Neither half of this decision touches it. The build should look at Chromium's layer tree and paint invalidations before it calls this done, since it's an eighth of what Backstage costs.
