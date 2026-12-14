// Coalescing (decision 0058): a busy system sends Backstage far more message events than anyone can
// read, and the cost of carrying and drawing them follows how many there are. Whatever carries
// frames in batches thins each batch to what the UI shows: every actor's last few messages and its
// deepest, whole, and a count of the rest. The source can't do this itself, since it has no
// cadence of its own: its clock is the system's, which may run far faster than the page.

import { checkInt, checkKeys, describe } from '../checks.js';
import type { CoalesceOptions, Frame, OmittedActor, WireEvent } from './types.js';

const OPTIONS = new Set(['messagesPerActor']);
const DEFAULT_MESSAGES_PER_ACTOR = 3;

/**
 * How many left-out messages wait for their end at most. A message that never ends, such as one
 * the source lost, is forgotten past it, and its end would then go through: still counted once,
 * and harmless, since a UI ignores the end of a message it never saw.
 */
export const MAX_LEFT_OUT = 10_000;

type Delivered = Extract<WireEvent, { type: 'delivered' }>;
type MessageEvent = Extract<WireEvent, { type: 'delivered' | 'processed' }>;

/** What one batch left out of one actor's messages, as it's counted. */
interface Gap {
  delivered: number;
  processed: number;
  depth: number;
  at: number;
  stateChanged: boolean;
  lastId: number | undefined;
}

/**
 * Makes a coalescer, for a transport that carries a source's frames in batches: call it on each
 * batch, in order, and send what it returns. It keeps what it needs from one batch to the next, so
 * give each connection its own. Per batch:
 *
 * - Every frame but `delivered` and `processed` events goes through as it is, in order: lifecycle
 *   events, `deadLetter`s included, `cluster` frames, `hello`s, and frame types it doesn't know.
 * - For each actor, its last `messagesPerActor` messages and the one whose `delivered` left its
 *   mailbox deepest go through whole. A kept message's end, a `processed` or a `deadLetter`, goes
 *   through whenever it comes, so every `delivered` a UI sees still ends exactly once.
 * - A message whose handler threw is kept too, so a UI can tell which one it was: its `processed`,
 *   which comes just before its `failed`, always goes through, and so does its `delivered` when
 *   it's in the same batch.
 * - The rest are left out, and so are their ends, in this batch or a later one. One `omitted`
 *   frame at the batch's end counts them per actor, with how each mailbox was left.
 * - A batch with no more than `messagesPerActor` messages for every actor, and no end of one left
 *   out before, comes back unchanged. So coalescing only bites when a batch holds more than anyone
 *   could read.
 *
 * A `hello` starts a new connection, so what came before it is forgotten.
 * @example
 * ```ts
 * import { coalesceFrames, type BackstageSource, type Frame } from '@kylewillett/troupe/backstage';
 * declare const source: BackstageSource;
 * declare function post(frames: Frame[]): void;
 *
 * // A worker's bridge, sending a batch of frames every animation frame.
 * const coalesce = coalesceFrames();
 * let batch: Frame[] = [];
 * source.connect((frame) => batch.push(frame));
 * setInterval(() => {
 *   if (batch.length === 0) return;
 *   post(coalesce(batch));
 *   batch = [];
 * }, 16);
 * ```
 * @throws TypeError unless `opts.messagesPerActor` is a non-negative integer. The coalescer throws
 * TypeError unless it's given an array.
 */
export function coalesceFrames(opts?: CoalesceOptions): (frames: readonly Frame[]) => Frame[] {
  const limit = checkOptions(opts);
  // Messages left out whose end hasn't come, oldest first.
  let leftOut = new Set<number>();
  return (frames) => {
    // Checked as unknown, since a readonly array narrows to any[].
    const given: unknown = frames;
    if (!Array.isArray(given)) {
      throw new TypeError(`coalesceFrames: frames must be an array, got ${describe(frames)}`);
    }
    const out: Frame[] = [];
    let start = 0;
    frames.forEach((frame, i) => {
      if (frame.type !== 'hello') return;
      segment(frames.slice(start, i), limit, leftOut, out);
      leftOut = new Set();
      out.push(frame);
      start = i + 1;
    });
    segment(start === 0 ? frames : frames.slice(start), limit, leftOut, out);
    while (leftOut.size > MAX_LEFT_OUT) {
      const oldest = leftOut.values().next().value;
      if (oldest === undefined) break;
      leftOut.delete(oldest);
    }
    return out;
  };
}

function checkOptions(opts: unknown): number {
  if (opts === undefined) return DEFAULT_MESSAGES_PER_ACTOR;
  checkKeys(opts, OPTIONS, 'coalesceFrames');
  const { messagesPerActor = DEFAULT_MESSAGES_PER_ACTOR } = opts as {
    messagesPerActor?: unknown;
  };
  checkInt(messagesPerActor, 'coalesceFrames: messagesPerActor', { min: 0 });
  return messagesPerActor as number;
}

const eventOf = (frame: Frame): WireEvent | undefined =>
  frame.type === 'event' ? frame.event : undefined;

/** Coalesces frames with no `hello` among them onto `out`. */
function segment(
  frames: readonly Frame[],
  limit: number,
  leftOut: Set<number>,
  out: Frame[],
): void {
  const failing = failingIds(frames);
  const kept = keptIds(frames, limit, failing);
  if (kept === undefined && !endsLeftOut(frames, leftOut)) {
    for (const frame of frames) {
      forgetDeadLetter(frame, leftOut);
      out.push(frame);
    }
    return;
  }
  const gaps = new Map<string, Gap>();
  // How each mailbox was left by the batch's last message event to it, kept or not.
  const last = new Map<string, { depth: number; at: number }>();
  for (const frame of frames) {
    const event = eventOf(frame);
    if (event?.type === 'delivered' || event?.type === 'processed') {
      last.set(event.path, { depth: event.depth, at: event.at });
      if (leaveOut(event, kept, failing, leftOut)) count(gaps, event);
      else out.push(frame);
      continue;
    }
    forgetDeadLetter(frame, leftOut);
    out.push(frame);
  }
  if (gaps.size > 0) out.push({ type: 'omitted', actors: omitted(gaps, last) });
}

/** A dead letter ends a message: one left out needs no more watching for. */
function forgetDeadLetter(frame: Frame, leftOut: Set<number>): void {
  const event = eventOf(frame);
  if (event?.type === 'deadLetter' && event.id !== undefined) leftOut.delete(event.id);
}

/**
 * The ids of the `delivered` events to keep, or `undefined` when no actor has more than `limit`,
 * and every one is kept.
 */
function keptIds(
  frames: readonly Frame[],
  limit: number,
  failing: ReadonlySet<number>,
): Set<number> | undefined {
  const byActor = new Map<string, Delivered[]>();
  for (const frame of frames) {
    const event = eventOf(frame);
    if (event?.type !== 'delivered') continue;
    const list = byActor.get(event.path);
    if (list === undefined) byActor.set(event.path, [event]);
    else list.push(event);
  }
  let kept: Set<number> | undefined;
  for (const list of byActor.values()) {
    if (list.length <= limit) continue;
    kept ??= new Set(allIds(byActor, limit));
    for (const e of list.slice(list.length - limit)) kept.add(e.id);
    kept.add(deepest(list).id);
  }
  if (kept !== undefined) for (const id of failing) kept.add(id);
  return kept;
}

/** The ids of every actor's messages that are within the limit, all kept. */
function* allIds(byActor: ReadonlyMap<string, readonly Delivered[]>, limit: number) {
  for (const list of byActor.values()) {
    if (list.length <= limit) for (const e of list) yield e.id;
  }
}

/** The `delivered` that left the mailbox deepest: the latest of those that did, for its peak. */
function deepest(list: readonly Delivered[]): Delivered {
  // The list is never empty: it was made with its first event.
  let best = list[0] as Delivered;
  for (const e of list) if (e.depth >= best.depth) best = e;
  return best;
}

/**
 * The ids of the messages whose handlers threw: each `processed` just before a `failed` of the
 * same actor, since a cell publishes one right after the other (decision 0020).
 */
function failingIds(frames: readonly Frame[]): Set<number> {
  const failing = new Set<number>();
  for (let i = 1; i < frames.length; i++) {
    const event = eventOf(frames[i] as Frame); // i < frames.length
    if (event?.type !== 'failed') continue;
    const before = eventOf(frames[i - 1] as Frame);
    if (before?.type === 'processed' && before.path === event.path) failing.add(before.id);
  }
  return failing;
}

/** Whether any `processed` in the batch ends a message left out before. */
function endsLeftOut(frames: readonly Frame[], leftOut: ReadonlySet<number>): boolean {
  if (leftOut.size === 0) return false;
  return frames.some((frame) => {
    const event = eventOf(frame);
    return event?.type === 'processed' && leftOut.has(event.id);
  });
}

/** Whether to leave `event` out, keeping track of left-out messages whose end is still to come. */
function leaveOut(
  event: MessageEvent,
  kept: ReadonlySet<number> | undefined,
  failing: ReadonlySet<number>,
  leftOut: Set<number>,
): boolean {
  if (event.type === 'processed') return leftOut.delete(event.id) && !failing.has(event.id);
  if (kept === undefined || kept.has(event.id)) return false;
  leftOut.add(event.id);
  return true;
}

function count(gaps: Map<string, Gap>, event: MessageEvent): void {
  let gap = gaps.get(event.path);
  if (gap === undefined) {
    gap = { delivered: 0, processed: 0, depth: 0, at: 0, stateChanged: false, lastId: undefined };
    gaps.set(event.path, gap);
  }
  if (event.type === 'delivered') {
    gap.delivered++;
    gap.lastId = event.id;
  } else {
    gap.processed++;
    if (event.stateChanged) gap.stateChanged = true;
  }
}

function omitted(
  gaps: ReadonlyMap<string, Gap>,
  last: ReadonlyMap<string, { depth: number; at: number }>,
): OmittedActor[] {
  return [...gaps].map(([path, gap]) => {
    // Every gap's path had a message event, which set its last.
    const { depth, at } = last.get(path) ?? gap;
    const { delivered, processed, stateChanged, lastId } = gap;
    return {
      path,
      delivered,
      processed,
      depth,
      at,
      stateChanged,
      ...(lastId === undefined ? {} : { lastId }),
    };
  });
}
