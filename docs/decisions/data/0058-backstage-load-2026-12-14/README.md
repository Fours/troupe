# 0058's measurements

The numbers behind [0058](../../0058-backstage-draws-a-busy-system-at-a-readable-rate.md), all in [runs.json](runs.json): one entry per measurement, 10 s each, in ms of main-thread time per second of real time. The machine, the browser and the page are in its header.

## How they were taken

1. Copy Signal Box at `2064d5b` somewhere outside both repositories, `node_modules` included (`rsync -a --exclude .git ../signal-box/ <copy>/`). Nothing below touches either repository.
2. Build Backstage's UI unminified from Troupe at `773c51c`, whose `backstage/` and `src/backstage/` are as `v1.7.0` shipped them: a Vite config that merges `backstage/vite.ui.config.ts` with `build: { minify: false, outDir: <out> }` and `rolldownOptions.output.minify: false`, then `npx vite build --config` it. Copy its `index.js` over `<copy>/node_modules/@kylewillett/troupe/dist/backstage/ui/index.js`.
3. In the copy, add `minify: false` to `site/vite.config.ts`'s `build`, then `npx vite build --config site/vite.config.ts` and `npx vite preview --config site/vite.config.ts --port 4890`. Component and function names survive, so a CPU profile names them.
4. `node profile.mjs --throttle <n> --seconds 10 --modes frames,trace --name <name>` (below) opens `?seed=1&speed=256`, waits for railway time 7:10, opens Backstage, selects the junction, slows the CPU with `Emulation.setCPUThrottlingRate`, counts frames and long animation frames for 10 s, then records a trace for 10 s and sums each trace event's self time on the renderer's main thread. `--modes cpu` takes a V8 CPU profile instead, and `--closed` leaves Backstage closed.
5. Each variant is the built UI file with one patch (`ablate.py`, below), run with `TAG=_1x THROTTLE=1 python3 ablate.py <ui file> base,noApply,...`. The coalescing prototype is the patch to the copy's `src/worker/backstage.ts` at the end, built into a second `site/dist`.
6. `ablate.py` passes anything after the variant list on to `profile.mjs`, such as `--css ".backstage{display:none}"`, which adds a style sheet once Backstage is open: the `noApply_1x_hidden`, `_hide_*`, `_contain` and `_layer` runs.
7. `python3 sum2.py <names>` prints the table the record quotes. `node stats.mjs` counts the worker's messages, frames and bytes for 5 s with Backstage open.

Noise: the unthrottled baseline measured 257 and 219 ms/s in two runs, so differences under about 20 ms/s at 1× are noise. At 6×, the baseline gave 30 and 16 long frames, and the prototypes repeated within 2 (`*_6xr`, `*_B6xr`).

## The CPU profile at 1×, by where the time went

From `--modes cpu` on the baseline, unthrottled, ms per second, JavaScript only (`(program)`, the browser's own work, was 154):

| Where | ms/s |
| --- | --- |
| The page's `onmessage`, its own time: reading `event.data`, which deserializes the frames | 37 |
| React in Backstage's UI: reconciling | 21 |
| React in Backstage's UI: committing to the DOM | 18 |
| `store.apply` | 14 |
| Backstage's components' own bodies (`Value`'s nodes 4, `Messages` 2, `DepthChart` 2, `Timeline` 1, `Tree` 1) | 10 |
| Signal Box's own page | 27 |
| `store.view` | 2 |
| Signal Box's client receiving frames | 1 |


## `profile.mjs`

```js
// Profiles Signal Box's built page (a scratch copy, with Troupe's UI unminified) at 256× with
// Backstage open on the junction's interlocking. Modes run in one page, one after the other:
// frames (long-animation-frame count), trace (main-thread time by trace event, self time), cpu
// (JS self and inclusive time by function). Options: --throttle n, --seconds s, --css "<rules>",
// --no-select, --out dir, --modes frames,trace,cpu.
import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
const require = createRequire('<copy>/package.json');
const { chromium } = require('playwright');

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? fallback : process.argv[i + 1];
};
const flag = (name) => process.argv.includes(`--${name}`);
const throttle = Number(arg('throttle', '6'));
const seconds = Number(arg('seconds', '10'));
const css = arg('css', '');
const modes = arg('modes', 'frames,trace,cpu').split(',');
const out = arg('out', 'out');
const port = arg('port', '4890');
const closed = flag('closed');
mkdirSync(out, { recursive: true });

const secondsOf = (shown) => {
  const [h = '0', m = '0', s = '0'] = (shown ?? '').split(':');
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
const page = await context.newPage();
await page.goto(`http://localhost:${port}/?seed=1&speed=256`);
const panel = page.getByRole('group', { name: 'Signalling panel: Demo network' });
await panel.waitFor();
const time = page.getByLabel('Railway time');
while (secondsOf(await time.textContent()) < 7 * 3600 + 600) await page.waitForTimeout(250);
if (!closed) {
  await page.getByRole('button', { name: 'Backstage', exact: true }).click();
  if (!flag('no-wait')) await page.getByRole('tree', { name: 'Actors' }).waitFor({ timeout: 15000 }); else await page.waitForTimeout(3000);
  if (!flag('no-select')) {
    await panel.getByRole('button', { name: /^Junction: .*Backstage/ }).click();
    if (!flag('no-wait')) await page.getByRole('region', { name: 'Details: junction' }).waitFor();
  }
}
if (css !== '') await page.addStyleTag({ content: css });
const cdp = await context.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
await page.waitForTimeout(1000);

const result = { throttle, seconds, css, closed };
const rows = await page.evaluate(() => document.querySelectorAll('.bs-row').length);
result.rows = rows;

if (modes.includes('frames')) {
  await page.evaluate(() => {
    window.watchStart = performance.now();
    window.framesDrawn = 0;
    window.longFrames = [];
    const count = () => {
      window.framesDrawn++;
      requestAnimationFrame(count);
    };
    requestAnimationFrame(count);
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) window.longFrames.push(Math.round(e.duration));
    }).observe({ type: 'long-animation-frame' });
  });
  const from = secondsOf(await time.textContent());
  await page.waitForTimeout(seconds * 1000);
  const railway = secondsOf(await time.textContent()) - from;
  const drawn = await page.evaluate(() => window.framesDrawn);
  const long = await page.evaluate(() => window.longFrames);
  result.frames = { railwaySeconds: railway, drawn, long: long.length, longest: Math.max(0, ...long) };
}

if (modes.includes('trace')) {
  const events = [];
  cdp.on('Tracing.dataCollected', ({ value }) => events.push(...value));
  const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.start', {
    traceConfig: {
      includedCategories: [
        'devtools.timeline',
        'disabled-by-default-devtools.timeline',
        'v8',
        'blink',
        'toplevel',
        'blink.user_timing',
        'loading',
      ],
      excludedCategories: ['*'],
    },
    transferMode: 'ReportEvents',
  });
  await page.waitForTimeout(seconds * 1000);
  await cdp.send('Tracing.end');
  await done;
  result.trace = summarizeTrace(events, seconds);
}

if (modes.includes('cpu')) {
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
  await cdp.send('Profiler.start');
  await page.waitForTimeout(seconds * 1000);
  const { profile } = await cdp.send('Profiler.stop');
  writeFileSync(`${out}/${arg('name', 'run')}.cpuprofile`, JSON.stringify(profile));
  result.cpu = summarizeProfile(profile, seconds);
}

await browser.close();
const name = arg('name', 'run');
writeFileSync(`${out}/${name}.json`, JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));

/** Main-thread self time per trace event name, in ms per second of real time. */
function summarizeTrace(events, secs) {
  const main = events.find(
    (e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain',
  );
  if (main === undefined) return { error: 'no main thread' };
  const mine = events
    .filter((e) => e.pid === main.pid && e.tid === main.tid && e.ph === 'X' && e.dur !== undefined)
    .sort((a, b) => a.ts - b.ts || b.dur - a.dur);
  const self = new Map();
  const under = new Map(); // self time by (top-level context, name)
  const stack = [];
  const contextOf = () => {
    for (const s of stack) {
      if (s.name === 'FireAnimationFrame') return 'rAF';
      if (s.name === 'EventDispatch' && s.args?.data?.type === 'message') return 'message';
      if (s.name === 'FunctionCall' && stack.length > 0) {
        /* keep looking for a more specific context */
      }
    }
    for (const s of stack) {
      if (s.name === 'TimerFire') return 'timer';
      if (s.name === 'EventDispatch') return `event:${s.args?.data?.type}`;
    }
    return 'other';
  };
  const close = (until) => {
    while (stack.length > 0 && stack[stack.length - 1].end <= until) stack.pop();
  };
  for (const e of mine) {
    close(e.ts);
    const node = { name: e.name, end: e.ts + e.dur, args: e.args, child: 0 };
    const parent = stack[stack.length - 1];
    if (parent !== undefined) parent.child += e.dur;
    stack.push(node);
    node.ctx = contextOf();
    node.dur = e.dur;
  }
  // Second pass for self times, now that every child sum is known.
  const stack2 = [];
  const nodes = [];
  for (const e of mine) {
    while (stack2.length > 0 && stack2[stack2.length - 1].end <= e.ts) stack2.pop();
    const node = { name: e.name, end: e.ts + e.dur, dur: e.dur, child: 0, args: e.args, parents: [...stack2] };
    const parent = stack2[stack2.length - 1];
    if (parent !== undefined) parent.child += e.dur;
    stack2.push(node);
    nodes.push(node);
  }
  let busy = 0;
  for (const n of nodes) {
    const s = Math.max(0, n.dur - n.child) / 1000;
    if (n.parents.length === 0) busy += n.dur / 1000;
    self.set(n.name, (self.get(n.name) ?? 0) + s);
    let ctx = 'other';
    for (const p of [...n.parents, n]) {
      if (p.name === 'FireAnimationFrame') {
        ctx = 'rAF';
        break;
      }
      if (p.name === 'EventDispatch' && p.args?.data?.type === 'message') {
        ctx = 'message';
        break;
      }
    }
    if (ctx === 'other' && n.parents.length > 0) {
      const top = n.parents.find((p) => p.name !== 'RunTask' && p.name !== 'ThreadControllerImpl::RunTask');
      if (top !== undefined) ctx = `in:${top.name}`;
    }
    const key = `${ctx} | ${n.name}`;
    under.set(key, (under.get(key) ?? 0) + s);
  }
  const perSec = (m) =>
    Object.fromEntries(
      [...m]
        .filter(([, v]) => v / secs >= 0.2)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => [k, Math.round((v / secs) * 10) / 10]),
    );
  return { busyMsPerSec: Math.round((busy / secs) * 10) / 10, selfMsPerSec: perSec(self), byContext: perSec(under) };
}

/** JS self and inclusive time per function, in ms per second of real time. */
function summarizeProfile(profile, secs) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const label = (n) => {
    const { functionName, url, lineNumber } = n.callFrame;
    const file = url.split('/').pop();
    return `${functionName || '(anon)'} ${file}:${lineNumber + 1}`;
  };
  const self = new Map();
  const incl = new Map();
  const dts = profile.timeDeltas;
  for (let i = 0; i < profile.samples.length; i++) {
    const dt = (dts[i + 1] ?? dts[i] ?? 0) / 1000;
    let id = profile.samples[i];
    const node = byId.get(id);
    const l = label(node);
    self.set(l, (self.get(l) ?? 0) + dt);
    const seen = new Set();
    while (id !== undefined) {
      const lab = label(byId.get(id));
      if (!seen.has(lab)) {
        seen.add(lab);
        incl.set(lab, (incl.get(lab) ?? 0) + dt);
      }
      id = parent.get(id);
    }
  }
  const top = (m, n) =>
    Object.fromEntries(
      [...m]
        .sort((a, b) => b[1] - a[1])
        .slice(0, n)
        .map(([k, v]) => [k, Math.round((v / secs) * 10) / 10]),
    );
  return { self: top(self, 40), inclusive: top(incl, 70) };
}
```

## `ablate.py`

```py
import sys, shutil, subprocess, json
A='../sb/site/dist/assets/'+sys.argv[1]
import os
TAG=os.environ.get('TAG','')
P={
 'calmDetails': [
  ("now: view.now", "now: held.current.now"),
  ("const actor = view.actors.find((a) => a.path === selected);", "const found = view.actors.find((a) => a.path === selected); const held = (0, import_react.useRef)({ actor: void 0, now: 0, at: -1e9 }); const tnow = performance.now(); if (found?.path !== held.current.actor?.path || found?.phase !== held.current.actor?.phase || tnow - held.current.at >= 250) held.current = { actor: found, now: view.now, at: tnow }; const actor = held.current.actor;"),
  ("jsx)(Details, {", "jsx)(DetailsMemo, {"),
  ("jsx)(Timeline, {", "jsx)(TimelineMemo, {"),
  ("function Backstage({ client, selected, onSelect, explain = {} }) {", "var DetailsMemo = (0, import_react.memo)(Details); var TimelineMemo = (0, import_react.memo)(Timeline);\nfunction Backstage({ client, selected, onSelect, explain = {} }) {"),
 ],

 'noValue': [("function Value({ value, diff = NO_DIFF }) {", "function Value({ value, diff = NO_DIFF }) { return null;")],
 'noMessages': [("function Messages({ messages }) {", "function Messages({ messages }) { return null;")],
 'noDepthChart': [("function DepthChart({ samples, now }) {", "function DepthChart({ samples, now }) { return null;")],
 'stateOnce': [("\t\tversion,\n\t\tgate\n\t]);", "\t\tgate\n\t]);")],
 'timelineOnce': [("persistenceId,\n\t\tlastSeq\n\t]);", "persistenceId\n\t]);")],
 'requestsOnce': [("\t\tversion,\n\t\tgate\n\t]);", "\t\tgate\n\t]);"),("persistenceId,\n\t\tlastSeq\n\t]);", "persistenceId\n\t]);")],

 'base': [],
 'noApply': [("store.apply(f);\n\t\t\t\t\tif (changed) return;", "if (f.type !== 'event') store.apply(f); else return;\n\t\t\t\t\tif (changed) return;")],
 'noReact': [("published = store.view();\n\t\t\t\t\t\tnotify();", "published = store.view();")],
 'noTree': [("function Tree({ actors, flows, selected, onSelect }) {", "function Tree({ actors, flows, selected, onSelect }) { return null;")],
 'noFlows': [("children: flows.map((flow) => {", "children: [].map((flow) => {")],
 'noDetails': [("function Details({ client, actor, now }) {", "function Details({ client, actor, now }) { return null;")],
 'noTimeline': [("function Timeline({ client, actor }) {", "function Timeline({ client, actor }) { return null;")],
 'noDetailsTimeline': [("function Details({ client, actor, now }) {", "function Details({ client, actor, now }) { return null;"),("function Timeline({ client, actor }) {", "function Timeline({ client, actor }) { return null;")],
}
src=open('pristine-ui.js').read()
for name in sys.argv[2].split(','):
  s=src
  for a,b in P[name]:
    assert s.count(a)==1,(name,a); s=s.replace(a,b)
  open(A,'w').write(s)
  extra = sys.argv[3:] 
  r=subprocess.run(['node','profile.mjs','--throttle',os.environ.get('THROTTLE','6'),'--seconds','10','--modes','frames,trace','--name',name+TAG]+(['--no-wait'] if name in ('noReact','noTree') else [])+extra, capture_output=True, text=True)
  if r.returncode: print(name, r.stderr[-800:])
open(A,'w').write(src)
```

## `sum2.py`

```py
import json,sys
def load(n): return json.load(open(f'out/{n}.json'))
REN=['LocalFrameView::performLayout','Layout','InlineNode::ShapeTextIncludingFirstLine','LocalFrameView::UpdateStyleAndLayout','Blink.Layout.UpdateTime','InlineNode::FindSvgTextChunks','SvgTextLayoutAlgorithm::Layout','Document::recalcStyle','UpdateLayoutTree','Document::updateStyle','Paint','PaintArtifactCompositor::Update','Blink.CompositingInputs.UpdateTime','LocalFrameView::RunPaintLifecyclePhase','UpdateLayer','Blink.PrePaint.UpdateTime','Commit','Blink.Paint.UpdateTime','CullRectUpdate','Layerize','LocalFrameView::RunStyleAndLayoutLifecyclePhases','WebFrameWidgetImpl::UpdateLifecycle','Document::UpdateStyleAndLayout','PageAnimator::serviceScriptedAnimations','AnimationTimeline::serviceAnimations','HitTest','LayoutView::HitTest','Document::rebuildLayoutTree','PaintController::commitNewDisplayItems','LocalFrameView::performPostLayoutTasks','InlineNode::SetTextWithOffset']
print(f"{'run':22}{'frames/s':>9}{'long':>6}{'busy':>7}{'deser':>7}{'msgJS':>7}{'rafJS':>7}{'render':>7}{'gc':>5}  per frame: raf+render ms")
for n in sys.argv[1:]:
  r=load(n); t=r['trace']; c=t['byContext']; s=t['selfMsPerSec']
  secs=r['seconds']; fps=r['frames']['drawn']/secs
  deser=s.get('SerializedScriptValueFactory::deserialize',0)
  msg=sum(v for k,v in c.items() if (k.startswith('in:HandlePostMessage') or k.startswith('in:MessagePort::Accept') or k.startswith('message |')) and 'deserialize' not in k and 'GC' not in k)
  raf=sum(v for k,v in c.items() if k.startswith('rAF |') and 'GC' not in k)
  ren=sum(s.get(k,0) for k in REN)
  gc=sum(v for k,v in s.items() if k.startswith('V8.GC'))
  print(f"{n:22}{fps:9.0f}{r['frames']['long']:6}{t['busyMsPerSec']:7.0f}{deser:7.0f}{msg:7.0f}{raf:7.0f}{ren:7.0f}{gc:5.0f}  {(raf+ren)/max(fps,1):.2f}")
```

## `stats.mjs`

```js
import { createRequire } from 'node:module';
const require = createRequire('<copy>/package.json');
const { chromium } = require('playwright');
const secondsOf = (s) => { const [h='0',m='0',x='0']=(s??'').split(':'); return +h*3600 + +m*60 + +x; };
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
await page.addInitScript(() => {
  const W = window.Worker;
  window.stats = { on: false, msgs: {}, events: {}, answers: {}, frameMsgs: 0, frames: 0, bytes: {} };
  window.Worker = class extends W {
    constructor(...a) {
      super(...a);
      this.addEventListener('message', (e) => {
        const s = window.stats; if (!s.on) return;
        const m = e.data; let k = m.type;
        if (m.type === 'backstage') { k = `backstage.${m.frame.type}`;
          if (m.frame.type === 'frames') { s.frameMsgs++; for (const f of m.frame.frames) { s.frames++; const t = f.type === 'event' ? f.event.type : f.type; s.events[t] = (s.events[t] ?? 0) + 1; } }
          if (m.frame.type === 'answer') { const t = m.frame.response.type ?? 'error'; s.answers[t] = (s.answers[t] ?? 0) + 1; s.bytes['answer.'+t] = (s.bytes['answer.'+t] ?? 0) + JSON.stringify(m.frame.response).length; }
        }
        s.msgs[k] = (s.msgs[k] ?? 0) + 1;
        s.bytes[k] = (s.bytes[k] ?? 0) + JSON.stringify(m).length;
      });
    }
  };
});
await page.goto('http://localhost:4890/?seed=1&speed=256');
const panel = page.getByRole('group', { name: 'Signalling panel: Demo network' });
await panel.waitFor();
const time = page.getByLabel('Railway time');
while (secondsOf(await time.textContent()) < 7*3600+600) await page.waitForTimeout(250);
await page.getByRole('button', { name: 'Backstage', exact: true }).click();
await page.getByRole('tree', { name: 'Actors' }).waitFor({ timeout: 15000 });
await panel.getByRole('button', { name: /^Junction: .*Backstage/ }).click();
await page.getByRole('region', { name: 'Details: junction' }).waitFor();
await page.waitForTimeout(1000);
await page.evaluate(() => { window.stats.on = true; });
await page.waitForTimeout(5000);
const s = await page.evaluate(() => window.stats);
const dom = await page.evaluate(() => ({ all: document.querySelectorAll('*').length, backstage: document.querySelector('.backstage')?.querySelectorAll('*').length, tree: document.querySelector('.bs-tree')?.querySelectorAll('*').length, details: document.querySelector('.bs-details')?.querySelectorAll('*').length, value: [...document.querySelectorAll('.bs-value')].map(v=>v.querySelectorAll('*').length), timeline: document.querySelector('.bs-timeline')?.querySelectorAll('*').length, flows: document.querySelectorAll('.bs-flow').length, rows: document.querySelectorAll('.bs-row').length, rowsText: [...document.querySelectorAll('.bs-row')].map(r=>r.getAttribute('aria-label')) }));
console.log(JSON.stringify({ per5s: s, dom }, null, 1));
await browser.close();
```

## `coalesce.diff`

```diff
--- a/src/worker/backstage.ts	2026-12-13 13:10:37
+++ b/src/worker/backstage.ts	2026-12-14 07:45:35
@@ -123,7 +123,7 @@
 
   const flushOne = (id: number, c: Connection): void => {
     if (c.frames.length === 0) return;
-    const frames = c.frames;
+    const frames = coalesce(c.frames);
     c.frames = [];
     post({ type: 'frames', connection: id, frames });
   };
@@ -178,3 +178,41 @@
     },
   };
 }
+
+// PROTOTYPE (scratch copy only): per batch, per actor, keep the last K message events in full and
+// the delivered that left the mailbox deepest; drop the rest. Ends of kept messages are kept even
+// when they come in a later batch.
+const K = 3;
+const keptIds = new Set<number>();
+function coalesce(frames: Frame[]): Frame[] {
+  type Ev = { type: string; path?: string; id?: number; depth?: number };
+  const lastIds = new Map<string, number[]>();
+  const deepest = new Map<string, { id: number; depth: number }>();
+  for (const f of frames) {
+    if (f.type !== 'event') continue;
+    const e = f.event as unknown as Ev;
+    if (e.type !== 'delivered' || e.path === undefined || e.id === undefined) continue;
+    let ids = lastIds.get(e.path);
+    if (ids === undefined) lastIds.set(e.path, (ids = []));
+    ids.push(e.id);
+    if (ids.length > K) ids.shift();
+    const d = deepest.get(e.path);
+    if (d === undefined || (e.depth ?? 0) > d.depth) deepest.set(e.path, { id: e.id, depth: e.depth ?? 0 });
+  }
+  for (const ids of lastIds.values()) for (const i of ids) keptIds.add(i);
+  for (const d of deepest.values()) keptIds.add(d.id);
+  const out: Frame[] = [];
+  for (const f of frames) {
+    if (f.type !== 'event') { out.push(f); continue; }
+    const e = f.event as unknown as Ev;
+    if (e.type === 'delivered') { if (e.id !== undefined && keptIds.has(e.id)) out.push(f); continue; }
+    if (e.type === 'processed' || (e.type === 'deadLetter' && e.id !== undefined)) {
+      if (e.id !== undefined && keptIds.has(e.id)) { out.push(f); keptIds.delete(e.id); }
+      else if (e.type === 'deadLetter') out.push(f);
+      continue;
+    }
+    out.push(f);
+  }
+  if (keptIds.size > 5000) keptIds.clear();
+  return out;
+}
```
