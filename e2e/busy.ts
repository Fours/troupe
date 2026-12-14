import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';

// A busy system in a Web Worker, shown by the built /backstage/ui in the page, as Signal Box shows
// its railway (decision 0058). Every message goes through a region, a shard and an entity, so it's
// delivered three times, and each pace, 16 ms, sends PER_PACE of them: at the default, about 1,000
// frames a pace, the rate Signal Box's page met at 256×. The worker's bridge sends each pace's
// frames in one postMessage, coalesced unless the page's URL has ?raw. Only the page, its two
// scripts and dist/ are served.

export const ORIGIN = 'http://busy.test';
const DIST = new URL('../dist/', import.meta.url);

/** Messages sent into the region every pace, by default. */
export const PER_PACE = 170;

const PAGE = `<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>A busy system</title></head>
  <body>
    <main id="here"></main>
    <script type="module" src="/page.js"></script>
  </body>
</html>`;

// The page: a client on the worker, and Backstage with the junction selected.
const SCRIPT = `
import { mountBackstage } from '/dist/backstage/ui/index.js';

const worker = new Worker('/worker.js' + location.search, { type: 'module' });
let listener;
let next = 0;
const waiting = new Map();
worker.onmessage = ({ data }) => {
  if (data.kind === 'frames') {
    for (const frame of data.frames) listener?.(frame);
  } else if (data.kind === 'answer') {
    waiting.get(data.id)?.(data.res);
    waiting.delete(data.id);
  } else if (data.kind === 'stats') {
    window.stats.push(data);
  }
};
const client = {
  connect(l) {
    listener = l;
    worker.postMessage({ kind: 'connect' });
    return () => {
      listener = undefined;
    };
  },
  request(req) {
    return new Promise((done) => {
      const id = next++;
      waiting.set(id, done);
      worker.postMessage({ kind: 'request', id, req });
    });
  },
};
window.stats = [];
const ui = mountBackstage(document.getElementById('here'), {
  client,
  selected: '/user/region/shard-0/junction',
  onSelect: (path) => ui.update({ selected: path }),
});
window.ready = true;
`;

const WORKER = `
import { actor, createActorSystem, silentLogger } from '/dist/index.js';
import { backstage, coalesceFrames } from '/dist/backstage/index.js';
import { inMemoryPersistence, persistentActor } from '/dist/persistence/index.js';

const params = new URLSearchParams(location.search);
const raw = params.has('raw');
const perPace = Number(params.get('perPace') ?? ${String(PER_PACE)});
const SHARDS = 4;
const ENTITIES = 8;

const system = createActorSystem({ name: 'busy', logger: silentLogger });
const persistence = inMemoryPersistence();
const entity = actor({ initial: { n: 0, last: 0 }, receive: (s, m) => ({ n: s.n + 1, last: m.signal }) });
const junction = persistentActor({
  id: 'junction',
  persistence,
  initial: { routes: 0, last: 0 },
  onCommand: (s, cmd, { persist }) => persist({ type: 'routeSet', signal: cmd.signal }),
  onEvent: (s, e) => ({ routes: s.routes + 1, last: e.signal }),
});
const shard = (i) =>
  actor({
    initial(ctx) {
      const kids = [];
      for (let e = 0; e < ENTITIES; e++) kids.push(ctx.spawn(entity, 'entity-' + e));
      if (i === 0) kids.push(ctx.spawn(junction, 'junction'));
      return { kids };
    },
    receive(s, m) {
      s.kids[m.to % s.kids.length].tell(m);
      return s;
    },
  });
const region = actor({
  initial(ctx) {
    return { shards: Array.from({ length: SHARDS }, (_, i) => ctx.spawn(shard(i), 'shard-' + i)) };
  },
  receive(s, m) {
    s.shards[m.shard].tell(m);
    return s;
  },
});
const ref = system.spawn(region, 'region');

const source = backstage(system);
const coalesce = coalesceFrames();
let batch = [];
let delivered = 0;
let sent = 0;
let signal = 0;
setInterval(() => {
  for (let i = 0; i < perPace; i++) {
    signal++;
    ref.tell({ shard: signal % SHARDS, to: Math.floor(signal / SHARDS), signal });
  }
}, 16);
setInterval(() => {
  if (batch.length === 0) return;
  const frames = raw ? batch : coalesce(batch);
  batch = [];
  sent += frames.length;
  postMessage({ kind: 'frames', frames });
}, 16);
setInterval(() => {
  postMessage({ kind: 'stats', delivered, sent });
  delivered = 0;
  sent = 0;
}, 1000);
onmessage = ({ data }) => {
  if (data.kind === 'connect') {
    source.connect((frame) => {
      if (frame.type === 'event' && frame.event.type === 'delivered') delivered++;
      batch.push(frame);
    });
  } else if (data.kind === 'request') {
    void source.request(data.req).then((res) => postMessage({ kind: 'answer', id: data.id, res }));
  }
};
`;

/** One second of the worker's count: deliveries the source saw, and frames sent to the page. */
export interface BusyStats {
  readonly delivered: number;
  readonly sent: number;
}

declare global {
  interface Window {
    ready: boolean;
    stats: BusyStats[];
  }
}

/**
 * Opens the busy page, with `query` such as `?raw`, and waits for Backstage to draw. `ui` serves
 * another build of /backstage/ui in place of dist's, to measure one version against another.
 */
export async function openBusy(page: Page, query = '', ui?: URL): Promise<void> {
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== ORIGIN) {
      await route.abort();
    } else if (url.pathname === '/') {
      await route.fulfill({ contentType: 'text/html', body: PAGE });
    } else if (url.pathname === '/page.js') {
      await route.fulfill({ contentType: 'text/javascript', body: SCRIPT });
    } else if (url.pathname === '/worker.js') {
      await route.fulfill({ contentType: 'text/javascript', body: WORKER });
    } else if (url.pathname.startsWith('/dist/')) {
      const path = url.pathname.slice('/dist/'.length);
      const file = ui !== undefined && path === 'backstage/ui/index.js' ? ui : new URL(path, DIST);
      await route.fulfill({ contentType: 'text/javascript', body: readFileSync(file) });
    } else {
      await route.fulfill({ status: 404 });
    }
  });
  await page.goto(`${ORIGIN}/${query}`);
  await page.waitForFunction(() => window.ready);
}
