# 0058. Backstage shows a busy system at the rate a person can read it: message events are coalesced where frames cross, and the selected actor's panels redraw four times a second

- **Status:** Accepted
- **Date:** 2026-12-14
- **Milestone:** After 6, for Signal Box

## Context

Signal Box, a railway signalling app on a Troupe cluster, runs its railway in a Web Worker and shows one node in Backstage beside its panel. Its e2e frame test runs the page at 256× with Backstage open on the junction's interlocking. With Backstage closed, the page has no long frame even with Chromium's CPU throttled 10×. With it open, it has about 50 in 15 s at 6×, and GitHub's four-core runner sits near that edge. So the test now allows 1 frame in 100 past 50 ms (Signal Box's `e2e/frames.spec.ts`, commit 2064d5b). Signal Box had tried two cheaper crossings, drawing only the latest panel view and sending the frames as one JSON string, and neither changed anything.

At 256× the source on that node publishes about 29,500 messages a second, and every one is two frames, a `delivered` and a `processed` ([0020](0020-message-events-are-opt-in.md)). A message to an entity is delivered three times: to the region, the shard and the entity. The worker's bridge gathers a pace's frames, about every 16 ms, into one `postMessage`: about 1,020 frames and 335 KB of JSON a pace. Backstage shows very little of that. The tree shows each actor's depth, peak and the links of the last 600 ms of system time, which at 256× is about the last pace. Details shows the selected actor's last 25 messages, which change entirely every pace. Nobody can read 60 versions of a table a second.

This record measures where the page's time goes and proposes how Troupe makes it cheaper. Signal Box's rule is to raise what it needs with Troupe, not work around it, so Signal Box's code is unchanged. Every number came from a scratch copy.

## Decision

Built in 1.8.0, as proposed, with what building it showed:

- **A coalescer in `/backstage`, for whatever carries frames in batches.** `coalesceFrames(options?)` returns a function a transport calls on each batch before it sends it, one per connection, since it keeps what it needs across batches. Per batch:
  - Every frame but `delivered` and `processed` events goes through as it is, in order: lifecycle events, `deadLetter`s among them, `cluster` frames, `hello`s, and frame types it doesn't know.
  - For each actor, its last `messagesPerActor` messages (3 by default), and the one whose `delivered` left its mailbox deepest, go through whole. A kept `delivered` keeps the event that ends it, a `processed` or a `deadLetter`, even when that event comes in a later batch. So every `delivered` the UI sees still ends exactly once (0020). Peak depths survive, and the last messages are the latest.
  - **The message whose handler threw is kept too.** Its `processed` comes just before its `failed` (0020), so the coalescer keeps any `processed` followed by a `failed` of the same actor, and its `delivered` when it's in the same batch. Without it, a UI that marks the message before a `failed` as the one that threw would mark a message that didn't. The store now marks it by id, so a failure among messages left out marks none.
  - For the messages it leaves out, it adds one frame at the batch's end, `{ type: 'omitted', actors: [{ path, delivered, processed, depth, at, stateChanged, lastId? }] }`. `processed` counts the ends left out, rather than the proposal's `ended`, since a `deadLetter` is never left out. Building the store showed three more fields were needed. `depth` and `at` are how the batch's last message event left the mailbox, since that event may be one left out, and the actor's depth would otherwise stay where the last kept event put it. `stateChanged` says whether any `processed` left out changed the state, without which the details panel wouldn't ask for it again. `lastId` is the last left-out `delivered`'s id, so the UI can place its "37 more" row before the kept messages that came after.
  - It remembers the left-out messages whose ends are still to come, at most 10,000. One forgotten past that has its end go through, which the store ignores, as it ignores the end of any message it never saw, and the totals stay right.
  - A batch with no more than `messagesPerActor` messages for any actor, and no end of one left out before, comes back unchanged. So there's no rate to tune: coalescing bites only when a batch holds more than anyone could read.
  - A `hello` is a new connection, so the coalescer forgets what came before it, and coalesces either side of it on its own.
- **Who calls it.** Signal Box's bridge calls it on each pace's frames. `serveBackstage`, which already gathered each connection's frames into one server-sent event every 50 ms, coalesces each batch with that connection's coalescer. In the page, `useBackstage` gathers the frames that arrive between two animation frames and coalesces them before `store.apply`, so the store's work is bounded too. A hidden tab draws no animation frames, so past 5,000 waiting frames they're coalesced and applied without one.
- **The protocol stays at version 2.** `omitted` is a new frame type, which a minor version may add ([0039](0039-what-1-0-promises.md)). An older UI skips it, and sees a stream with fewer messages in it, every one of them whole. A coalesced stream is still the source's stream with frames left out, which a UI already copes with, since messages that went in before it connected never appear either.
- **The UI redraws the selected actor's panels at most four times a second while they change.** A pacer (`backstage/src/ui/pace.ts`) passes the selected actor's view, and the time it was taken at, to Details and Timeline at most every 250 ms, with a trailing one so the last change shows when the system goes quiet or pauses. A new selection or a change of phase shows at once, in the same render. Both panels are memoized, and share one `state` request, which the pacer also bounds to four a second. The recent-messages table shows each `omitted` count as a row, "37 more messages, too many to show". The tree still draws every animation frame, so messages are still seen to move.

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

The runs above are the proposal's, on 1.7.0 with prototypes. What follows is the build's.

**Tests (2026-12-14).**

- `test/backstage/coalesce.test.ts`: a batch within the limit comes back as the same frame objects. Each actor keeps its last messages and its deepest, and the `omitted` frame counts the rest, with the depth after the batch's last message event, a left-out state change and `lastId`. A kept message's end comes through in a later batch, and a left-out one's doesn't. The end of a message it never saw passes. Every dead letter passes, and one forgets a left-out message. A message whose handler threw is kept, in its batch or, by its end, in a later one. Lifecycle events and unknown frames keep their order. Over 50 batches of three actors, what's shown plus what's counted is exactly what was sent. A `hello` starts over, and the bound on left-out messages forgets the oldest. Options and the argument are checked. A real source's burst comes out as each actor's last three.
- `test/node/backstage-server.test.ts`: `serveBackstage` coalesces each batch, on each connection's own coalescer.
- `test/backstage-ui/store.test.ts`: an `omitted` frame's counts reach the totals, its depth and state change reach the actor, and its row goes before the kept messages after it, or at the end. The message that threw is marked by id, so a failure after a left-out message's end marks none. Opening night's rush and bad request, coalesced every 300 frames, give the same totals and depths as the stream itself, and a store that skips `omitted`, as one older than this record does, sees every message it gets end.
- `test/backstage-ui/pace.test.ts`: the pacer on a `ManualScheduler`, passing at most one value an interval with a trailing one, a new key at once, nothing for a value that shows nothing new, and nothing once closed. On a testkit system told five messages every 16 ms for 2 s, the selected actor's view changed in each of 125 frames and was shown 8 times, then its last view once the system paused.
- Broken to see them fail, one at a time: ends judged by their own batch (3 tests failed), the failing message not kept (1), the deepest not kept (4), left-out ends not counted (8), the depth from the last kept event (1), no reset at a `hello` (1), counts left out of the totals (2), gaps put at the end (1), a failure marking the last message shown (1), a left-out state change ignored (1), no trailing redraw (3), a new selection waiting (1) and no pacing (5).

**An e2e frame test.** `e2e/busy.ts` is a page with the built `/backstage/ui` and a worker running a region, four shards and 33 entities, one of them a persistent `junction`, which the page selects. It sends 170 messages a pace, each delivered three times: 31,875 deliveries a second, as at Signal Box's 256×, crossing as 64,045 frames a second, or 14,608 coalesced. `e2e/frames.spec.ts` runs it for 10 s and allows no long frame. Frames a second and long frames, 8 s each ([runs](data/0058-backstage-build-2026-12-14/runs.json), `busyPage`):

| CPU throttle | 1.7.0's UI, raw | 1.7.0's UI, coalesced | This UI, raw | This UI, coalesced |
| --- | --- | --- | --- | --- |
| 1× | 60, 0 | 60, 0 | 60, 0 | 60, 0 |
| 6× | 40, 0 | 51, 0 | 60, 0 | 60, 0 |
| 10× | 15, 92 | 26, 2 | 33, 3 | 47, 0 |
| 12× | 10, 76 | | | 37, 1 |

The test passes at 10× on this build and fails on 1.7.0's UI with raw frames, with 113 long frames (`FRAMES_THROTTLE=10 FRAMES_QUERY=?raw FRAMES_UI=<1.7.0's UI>`). This page does less of its own drawing than Signal Box's, so it takes more throttling to reach the cliff. In CI it runs unthrottled, where it guards against a change that brings the cliff back.

**Signal Box's page, as built.** The copy was rebuilt three ways, and measured as before with `profile.mjs` ([how](data/0058-backstage-build-2026-12-14/README.md), [runs](data/0058-backstage-build-2026-12-14/runs.json), `signalBox`): on 1.7.0 as it ships, on this build with Signal Box unchanged, and on this build with its bridge calling `coalesceFrames()`, a three-line change. Frames a second and long frames in 10 s, repeats in brackets:

| | Unthrottled, busy ms/s | 6× | 10× |
| --- | --- | --- | --- |
| 1.7.0 | 277 | 21, 30 (22, 24) | 8, 79 |
| This build, Signal Box unchanged | 171 | 45, 0 (43, 1) | 15, 89 |
| This build, the bridge coalescing | 147 | 59, 0 (59, 0) | 31, 4 |

The build matches the prototypes. Upgrading Troupe alone does most of the work at 6×, since the UI coalesces what crosses between animation frames and paces the panels, but every frame still crosses, deserializing 27 ms/s unthrottled. With the bridge coalescing, deserializing is 5 ms/s, and at 6× every frame is drawn. Signal Box's own `e2e/frames.spec.ts` isn't run here: it's Signal Box's to run once it's on a release with this in it.

**The unexplained paint, explained.** With the store frozen at its `hello`, Signal Box's page is invalidated only by its own railway, its diagram's SVG and its clock: invalidation tracking lists nothing inside Backstage. But Backstage adds 13 composited layers to the page's 7, and Chromium redoes paint and layerization for the whole document on every frame the railway changes. Unthrottled, Paint is 27.7 ms/s with Backstage open and 9.8 with it hidden, and layerization (`PaintArtifactCompositor::Update`, all of it `Layerize`) 15.5 against 2.4. The layers are Backstage's scrollers, the tree and each state's value, composited for accelerated scrolling, and the content painted after them that overlaps them, which must be composited above them. With those three given `overflow: visible`, the layers go and layerization falls to 4.5 ms/s, but Paint rises to 36.8, since everything they clipped is painted. So it isn't something Backstage does each frame. It's what any page with scrolling panels costs while another part of the page animates, and neither half of this decision was meant to touch it.

## Consequences

- A busy actor's recent messages are a sample: the last few of each batch, with how many were left out between them. Below `messagesPerActor` messages per batch for every actor, nothing changes. Peaks survive, and totals stay right through the counts.
- Coalescing saves the page and the wire, not the system. The source still encodes every event as it happens ([0021](0021-backstage-only-watches.md)), since a message can change after it's sent, and the coalescer drops frames after that. Signal Box's worker keeps up at 256× already. Skipping the encoding for frames that will be dropped would need the coalescer inside the source, with a cadence the source doesn't have.
- The details panels lag the system by up to 250 ms while it's busy, and catch up when it stops.
- `serveBackstage`'s page gets the same server-sent events, every 50 ms, each a tenth the size under load, which is cheaper for the browser and the socket alike.
- A transport that doesn't coalesce works as before, and so does a UI that doesn't know `omitted`.
- Backstage's scrollers are composited layers, so a page that animates beside it pays for repainting and layerizing them every frame it draws, about 30 ms/s on Signal Box's page unthrottled, though nothing in Backstage changes. Fewer scrollers would cost less, but the tree and a state's value need to scroll. Drawing Backstage in a document of its own, such as an iframe, might isolate it, and is left for when a page needs it.
- A failure is shown against the message whose `processed` came just before it, by id. A cell publishes the two together (0020), which a test of the coalescer depends on.
