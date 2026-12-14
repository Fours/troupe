import { openBusy } from './busy.ts';
import { card, expect, test } from './fixtures.ts';
import { LOCAL } from './site.ts';

// The page keeps up: a rush of 30 customers at 4×, with Backstage drawing, and no animation frame
// takes longer than 50 ms. Chromium's long-animation-frame entries time every frame that runs
// past 50 ms, from its first task to its paint, which is what a visitor would feel as a stutter.

/** The budget for one frame, in ms. */
const BUDGET_MS = 50;

test(`a rush at 4× keeps every frame under ${String(BUDGET_MS)} ms`, async ({ demo: page }) => {
  await page.evaluate(() => {
    const seen: number[] = [];
    (window as unknown as { longFrames: number[] }).longFrames = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.push(Math.round(entry.duration));
    }).observe({ type: 'long-animation-frame' });
  });
  // The rush lands while the steady stream runs, and the details panel follows hamlet.
  await page.getByRole('button', { name: 'Rush' }).click();
  await page.waitForTimeout(5_000);
  const long = await page.evaluate(
    () => (window as unknown as { longFrames: number[] }).longFrames,
  );
  // Every entry is past 50 ms by definition, so there should be none.
  expect(long).toEqual([]);
});

// Festival night runs four or five systems in the page. Killing a node at 4×, through its
// failover, with Backstage drawing node-1, keeps the same budget.
test(`a kill at 4× on festival night keeps every frame under ${String(BUDGET_MS)} ms`, async ({
  festival: page,
}) => {
  // Past the start, once the shows have spread out.
  await expect
    .poll(
      async () => {
        const [m = '0', sec = '0'] = (
          (await page.getByLabel('Showtime').textContent()) ?? '0:0'
        ).split(':');
        return Number(m) * 60 + Number(sec);
      },
      { timeout: 20_000 },
    )
    .toBeGreaterThan(13);
  await page.evaluate(() => {
    const seen: number[] = [];
    (window as unknown as { longFrames: number[] }).longFrames = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.push(Math.round(entry.duration));
    }).observe({ type: 'long-animation-frame' });
  });
  await card(page, 'node-2').getByRole('button', { name: 'Kill node' }).click();
  // Long enough at 4× for the leases to run out and the shows to come back elsewhere.
  await page.waitForTimeout(5_000);
  const long = await page.evaluate(
    () => (window as unknown as { longFrames: number[] }).longFrames,
  );
  expect(long).toEqual([]);
});

// Rehearsal runs its seeds in a worker, so running them flat out costs the page nothing but
// drawing the counts, and the recorded runs it draws on the way.
test(`running seeds on the rehearsal page keeps every frame under ${String(BUDGET_MS)} ms`, async ({
  page,
}) => {
  await page.goto('rehearsal/');
  await expect(page.getByRole('figure', { name: 'One run: seed 1' })).toBeVisible({
    timeout: 20_000,
  });
  await page.evaluate(() => {
    const seen: number[] = [];
    (window as unknown as { longFrames: number[] }).longFrames = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.push(Math.round(entry.duration));
    }).observe({ type: 'long-animation-frame' });
  });
  await page.getByRole('button', { name: 'Run seeds' }).click();
  // Scroll through every drawing while the seeds run.
  for (let i = 0; i < 10; i++) {
    await page.mouse.wheel(0, 800);
    await page.waitForTimeout(500);
  }
  await expect
    .poll(async () => Number(await page.getByLabel('Runs', { exact: true }).textContent()))
    .toBeGreaterThan(10);
  const long = await page.evaluate(
    () => (window as unknown as { longFrames: number[] }).longFrames,
  );
  expect(long).toEqual([]);
});

// A busy system in a worker, as Signal Box runs its railway at 256×: about 32,000 deliveries a
// second, which cross as one batch a pace, with Backstage drawing the busiest persistent actor
// (decision 0058). To measure another version against this one, as the record does:
// FRAMES_THROTTLE slows the CPU by that factor, FRAMES_UI serves another build of /backstage/ui
// from its absolute path, and FRAMES_QUERY=?raw sends the frames uncoalesced. 1.7.0's UI on raw
// frames has long frames at 10× on the machine the record names, and this one has none.
test(`a busy system in a worker keeps every frame under ${String(BUDGET_MS)} ms`, async ({
  page,
}) => {
  test.skip(!LOCAL, 'tests the built package, not a deployed site');
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  const ui = process.env.FRAMES_UI;
  await openBusy(
    page,
    process.env.FRAMES_QUERY ?? '',
    ui === undefined ? undefined : new URL(`file://${ui}`),
  );
  await expect(page.getByRole('heading', { name: 'Details: junction' })).toBeVisible();
  // Coalescing shows: the junction's table counts what it left out, which no UI before 0058 does.
  if (ui === undefined) {
    await expect(page.getByText(/^\d+ more messages, too many to show$/).first()).toBeVisible();
  }
  const throttle = Number(process.env.FRAMES_THROTTLE ?? '1');
  if (throttle > 1) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle });
  }
  await page.evaluate(() => {
    const seen: number[] = [];
    (window as unknown as { longFrames: number[] }).longFrames = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.push(Math.round(entry.duration));
    }).observe({ type: 'long-animation-frame' });
  });
  await page.waitForTimeout(10_000);
  const { long, stats } = await page.evaluate(() => ({
    long: (window as unknown as { longFrames: number[] }).longFrames,
    stats: window.stats.slice(-8),
  }));
  // The worker kept up, at a rate like Signal Box's.
  const delivered = stats.reduce((n, s) => n + s.delivered, 0) / stats.length;
  expect(delivered).toBeGreaterThan(25_000);
  expect(long).toEqual([]);
  expect(errors).toEqual([]);
});
