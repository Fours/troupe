# 0058's measurements, as built

The numbers behind the Evidence of [0058](../../0058-backstage-draws-a-busy-system-at-a-readable-rate.md) once it was built, all in [runs.json](runs.json). The proposal's own measurements, on 1.7.0 with prototypes, are in [0058-backstage-load-2026-12-14](../0058-backstage-load-2026-12-14/), whose `profile.mjs` these runs reuse. Apple M5 Pro, 18 cores, macOS 26.4, Chromium 159.0.8154.6 headless through Playwright 1.65.1, at 1280×720, as there.

## Signal Box's page

1. A scratch copy of Signal Box at `2064d5b`, set up as the proposal's step 1 says, with its coalescing prototype taken back out of `src/worker/backstage.ts`, so the copy's bridge is Signal Box's own.
2. Three builds of the copy's site, each without minification:
   - `plain`: on 1.7.0, with its `/backstage/ui` unminified, as the proposal's baseline was.
   - `upgrade`: Signal Box unchanged, on this checkout's build of Troupe: the copy's `node_modules/@kylewillett/troupe/dist` replaced by this checkout's `dist/`, with `/backstage/ui` rebuilt unminified (`vite build` with `backstage/vite.ui.config.ts` merged with `build: { minify: false, rolldownOptions: { output: { minify: false } } }`). Only the UI's own coalescing and pacing are at work.
   - `both`: `upgrade`, with the bridge calling `coalesceFrames()`, one per connection, on each pace's frames before it posts them. That's the whole change Signal Box makes: a field on its `Connection` set to `coalesceFrames()`, and `c.coalesce(c.frames)` where it posted `c.frames`.
3. For each, `vite preview --config site/vite.config.ts --port 4890`, then `profile.mjs` four times: `--throttle 1 --modes frames,trace`, `--throttle 6 --modes frames`, `--throttle 10 --modes frames`, and `--throttle 6` again, each `--seconds 10`.

## The busy page in this repository

`e2e/busy.ts` serves a plain page with the built `/backstage/ui` from `dist/`, and a Web Worker running a busy system: a region, four shards and 33 entities, one of them a persistent `junction`, which the page selects. Each pace, 16 ms, the worker sends 170 messages into the region, each delivered three times, so its source sees 31,875 deliveries a second, and posts the pace's frames to the page in one message: 64,045 frames a second as they are (`?raw`), 14,608 coalesced. The frame test in `e2e/frames.spec.ts` runs it, and takes `FRAMES_THROTTLE`, `FRAMES_UI` (another build of `/backstage/ui`, by absolute path) and `FRAMES_QUERY` (`?raw`), so 1.7.0's UI can be measured against this one's:

```bash
npx playwright test --project frames --no-deps -g busy
FRAMES_THROTTLE=10 FRAMES_QUERY='?raw' FRAMES_UI=<1.7.0's index.js> npx playwright test --project frames --no-deps -g busy
```

1.7.0's UI was built from this repository at `a2b9db0`, whose `backstage/` is 1.7.0's: `git archive a2b9db0 backstage` into a folder under `node_modules/.cache/`, so it resolves this checkout's packages, then `vite build` with its `vite.ui.config.ts`. The runs in `busyPage` were taken by a script doing what the test does, for 8 s each after 3 s of warming up, with no other work on the machine.

## Backstage's paint, frozen

The proposal left one cost unexplained: Backstage's DOM painted and composited again on every frame the page draws, even when nothing in it changes. `paint.mjs` (below) measures it on the `both` build with the store patched to apply only `hello` and `cluster` frames, as the proposal's `noApply` was: `for (const f of coalesce(batch)) if (f.type !== 'event' && f.type !== 'omitted') store.apply(f);` in the built UI. It opens the page as `profile.mjs` does, reads the layer tree with `LayerTree` and each Backstage layer's compositing reasons, then traces 3 s with `disabled-by-default-devtools.timeline.invalidationTracking` and tallies the invalidations by node and reason. `--css` adds a style sheet, as before: the `hidden` and `noscroll` runs.

## `paint.mjs`

```js
// profile.mjs's start, opening Signal Box's page at 256× with Backstage on the junction, then the
// layer tree and 3 s of invalidations. Options: --css "<rules>", --closed, --no-select.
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
const port = arg('port', '4890');
const closed = flag('closed');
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
await page.waitForTimeout(1500);
const cdp = await context.newCDPSession(page);

// The layer tree: how many composited layers, how many inside Backstage, and why.
await cdp.send('DOM.enable');
await cdp.send('DOM.getDocument', { depth: -1 });
let layers = [];
cdp.on('LayerTree.layerTreeDidChange', (e) => {
  if (e.layers !== undefined) layers = e.layers;
});
await cdp.send('LayerTree.enable');
await page.waitForTimeout(1000);
const inBackstage = [];
for (const layer of layers) {
  if (layer.backendNodeId === undefined) continue;
  try {
    const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: layer.backendNodeId });
    const { result: r } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration:
        'function () { const el = this.nodeType === 1 ? this : this.parentElement; return el && el.closest(".backstage") ? (el.tagName + "." + [...el.classList].join(".")) : null; }',
      returnByValue: true,
    });
    if (r.value !== null) {
      const { compositingReasons = [] } = await cdp.send('LayerTree.compositingReasons', { layerId: layer.layerId }).catch(() => ({}));
      inBackstage.push({ node: r.value, w: Math.round(layer.width), h: Math.round(layer.height), why: compositingReasons });
    }
  } catch {}
}
await cdp.send('LayerTree.disable');

// Invalidations for 3 s: which nodes are invalidated for paint, and why.
const events = [];
cdp.on('Tracing.dataCollected', ({ value }) => events.push(...value));
const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
await cdp.send('Tracing.start', {
  traceConfig: {
    includedCategories: [
      'devtools.timeline',
      'disabled-by-default-devtools.timeline',
      'disabled-by-default-devtools.timeline.invalidationTracking',
      'blink',
      'cc',
    ],
    excludedCategories: ['*'],
  },
  transferMode: 'ReportEvents',
});
await page.waitForTimeout(3000);
await cdp.send('Tracing.end');
await done;
const main = events.find((e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain');
const mine = events.filter((e) => e.pid === main.pid && e.tid === main.tid);
const names = new Map();
const invalidated = new Map();
const durations = new Map();
for (const e of mine) {
  names.set(e.name, (names.get(e.name) ?? 0) + 1);
  if (e.ph === 'X' && e.dur !== undefined) durations.set(e.name, (durations.get(e.name) ?? 0) + e.dur / 1000);
  if (/InvalidationTracking/.test(e.name)) {
    const d = e.args?.data ?? {};
    const key = `${e.name} | ${d.nodeName ?? '?'} | ${d.reason ?? ''}`;
    invalidated.set(key, (invalidated.get(key) ?? 0) + 1);
  }
}
const top = (m, n = 25) => Object.fromEntries([...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [k, Math.round(v * 10) / 10]));
const perSec = (k) => Math.round(((durations.get(k) ?? 0) / 3) * 10) / 10;
console.log(JSON.stringify({
  layers: layers.length,
  backstageLayers: inBackstage.length,
  inBackstage: inBackstage.slice(0, 40),
  msPerSec: { Paint: perSec('Paint'), PrePaint: perSec('PrePaint'), Layerize: perSec('Layerize'), 'PaintArtifactCompositor::Update': perSec('PaintArtifactCompositor::Update'), UpdateLayerTree: perSec('UpdateLayerTree'), Layout: perSec('Layout'), UpdateLayoutTree: perSec('UpdateLayoutTree') },
  invalidations: top(invalidated),
}, null, 1));
await browser.close();
```

## The busy page's probe

```ts
// Measures the busy page: frames a second and long frames, per variant and CPU throttle.
import { chromium } from '@playwright/test';
import { openBusy } from '<troupe>/e2e/busy.ts';

const variants = (process.argv[2] ?? ',?raw').split(',');
const throttles = (process.argv[3] ?? '1,4').split(',').map(Number);
const seconds = Number(process.argv[4] ?? '10');
const browser = await chromium.launch();
const OLD = new URL('file://<1.7.0 ui>/index.js');
for (const variant of variants) {
  const old = variant.startsWith('old');
  const query = variant.replace(/^old:?/, '').replace(/^new:?/, '');
  for (const throttle of throttles) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    await openBusy(page, query, old ? OLD : undefined);
    await page.waitForTimeout(3000);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    await page.waitForTimeout(1000);
    const result = await page.evaluate(async (ms) => {
      const long: number[] = [];
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) long.push(Math.round(e.duration));
      }).observe({ type: 'long-animation-frame' });
      let frames = 0;
      const start = performance.now();
      await new Promise<void>((done) => {
        const tick = () => {
          frames++;
          if (performance.now() - start < ms) requestAnimationFrame(tick);
          else done();
        };
        requestAnimationFrame(tick);
      });
      const stats = window.stats.slice(-Math.floor(ms / 1000));
      return { fps: Math.round(frames / (ms / 1000)), long: long.length, worst: Math.max(0, ...long), stats };
    }, seconds * 1000);
    const avg = (k: 'delivered' | 'sent') => Math.round(result.stats.reduce((n, s) => n + s[k], 0) / result.stats.length);
    console.log(JSON.stringify({ variant, ui: old ? '1.7.0' : 'new', bridge: query.includes('raw') ? 'raw' : 'coalesced', throttle, fps: result.fps, long: result.long, worst: result.worst, deliveredPerS: avg('delivered'), framesSentPerS: avg('sent') }));
    await context.close();
  }
}
await browser.close();
```
