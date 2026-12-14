// A run's history (milestone 5, T5): everything the run did, as JSON, in simulation time. It's the
// only input to the invariants, which never look at the live system, and it's what a failure
// prints and a replay reproduces byte for byte. Every entry's `time` is simulation time, so entries
// from different nodes compare. An event keeps its own `at` too, its node's reading, which drifts.

import type { JsonValue } from '../json.js';
import type { NetworkMode } from './network.js';
import type { Fault, FaultPlan } from './plan.js';

/** The run as it began: what it was, and its plan. Always the history's first entry. */
export interface RunEntry {
  /** Always `run`. */
  readonly kind: 'run';
  /** Always 0. */
  readonly time: number;
  /** The run's seed, which every stream in it is drawn from. */
  readonly seed: number;
  /** The network mode the run used (decision 0035). */
  readonly mode: NetworkMode;
  /** Hosts started at once, then spares, then clients. */
  readonly nodes: readonly string[];
  /** The nodes that host shards but start only when the plan joins them. */
  readonly spares: readonly string[];
  /**
   * The nodes that run the workload, and that no node fault lands on. They host the types their
   * setup hosts, which each one's {@link StartEntry.hosts} says.
   */
  readonly clients: readonly string[];
  /** How long the run was to last, in ms of simulation time. */
  readonly durationMs: number;
  /** When the quiet tail began. */
  readonly quietFrom: number;
  /** The cluster's lease timings. */
  readonly leases: { readonly ttlMs: number; readonly renewMs: number; readonly marginMs: number };
  /** The faults the run carried out: drawn from the seed, or the plan it was given. */
  readonly plan: FaultPlan;
  /** Where the run was cut short, if it was: it ended here, not at `durationMs`. */
  readonly untilMs?: number;
}

/** A node incarnation started: `inc` counts its node's incarnations from 0, `uid` is its own. */
export interface StartEntry {
  /** Always `start`. */
  readonly kind: 'start';
  /** When it happened, in ms of simulation time. */
  readonly time: number;
  /** The node's name, which is its address. */
  readonly node: string;
  /** Which incarnation of the node, from 0. */
  readonly inc: number;
  /** The incarnation's uid, as a ref to it has it after `#`. */
  readonly uid: number;
  /** Its clock's drift as it started, drawn from its own stream. */
  readonly driftPpm: number;
  /**
   * The entity types it hosts, as its setup registered them with `sharding.init`, in the order it
   * did (decision 0057). Missing from a history before 1.7.0, and from one built by hand, where
   * `recovers` takes a host to host every type and a client none.
   */
  readonly hosts?: readonly string[];
}

/**
 * A node incarnation's process ended: `killed` by a fault, or `exited` once it had left the
 * cluster, gracefully or because it was downed. A restart is a new incarnation.
 */
export interface StopEntry {
  /** Always `stop`. */
  readonly kind: 'stop';
  /** When it happened, in ms of simulation time. */
  readonly time: number;
  /** The node's name, which is its address. */
  readonly node: string;
  /** Which incarnation of the node, from 0. */
  readonly inc: number;
  /** `killed` by a fault, or `exited` once it had left the cluster. */
  readonly why: 'killed' | 'exited';
}

/**
 * A system event from one node incarnation, as JSON: refs as `ref <address>#<uid><path>`, or
 * `ref /sharding/...` for an entity, and errors as `{ error, message }`. Message events are kept
 * only for entities.
 */
export interface EventEntry {
  /** Always `event`. */
  readonly kind: 'event';
  /** When it happened, in ms of simulation time. */
  readonly time: number;
  /** The node whose system published it. */
  readonly node: string;
  /** Which incarnation of the node, from 0. */
  readonly inc: number;
  /** The event, with its `type` and its node's `at`, and its other fields as JSON. */
  readonly event: { readonly type: string; readonly at: number } & Readonly<
    Record<string, JsonValue>
  >;
}

/** A fault began or ended. `index` is its place in the plan. */
export interface FaultEntry {
  /** Always `fault`. */
  readonly kind: 'fault';
  /** When it happened, in ms of simulation time. */
  readonly time: number;
  /** The fault's place in the run's plan, from 0. */
  readonly index: number;
  /**
   * Whether the fault began or ended: a kill once its node starts again, and a reset, a join or
   * a jump the moment it begins. Every fault ends unless the run is cut short first.
   */
  readonly phase: 'begin' | 'end';
  /** The fault, as the plan has it. */
  readonly fault: Fault;
}

/** A client began an operation on an entity. */
export interface InvokeEntry {
  /** Always `invoke`. */
  readonly kind: 'invoke';
  /** When it happened, in ms of simulation time. */
  readonly time: number;
  /** The operation's number in the run, from 0. */
  readonly op: number;
  /** The client that began it. */
  readonly client: string;
  /** Its name, such as `buy`. */
  readonly name: string;
  /** The entity it's on: its type and id. */
  readonly entity: { readonly type: string; readonly id: string };
}

/** A message an operation sent to its entity, in the order it sent them. */
export interface SendEntry {
  /** Always `send`. */
  readonly kind: 'send';
  /** When it happened, in ms of simulation time. */
  readonly time: number;
  /** The operation that sent it, as its {@link InvokeEntry.op}. */
  readonly op: number;
  /** The client the operation runs on. */
  readonly client: string;
  /** The message, as JSON: refs as `ref <address>#<uid><path>`, as an event's are. */
  readonly message: JsonValue;
}

/**
 * An operation ended: `ok` with its reply, `failed` with an error, or `unknown`, when it timed
 * out and its effect may or may not have happened.
 */
export interface CompleteEntry {
  /** Always `complete`. */
  readonly kind: 'complete';
  /** When it happened, in ms of simulation time. */
  readonly time: number;
  /** The operation that ended, as its {@link InvokeEntry.op}. */
  readonly op: number;
  /** How it ended. */
  readonly outcome: 'ok' | 'failed' | 'unknown';
  /** What its `run` resolved with, as JSON, for `ok`. */
  readonly reply?: JsonValue;
  /** What its `run` rejected with, in words, for `failed` and `unknown`. */
  readonly error?: string;
}

/** A journal append or lease call, once its caller had its answer or never would. */
export interface DatabaseEntry {
  /** Always `db`. */
  readonly kind: 'db';
  /** When it happened, in ms of simulation time. */
  readonly time: number;
  /** The node that made the call. */
  readonly node: string;
  /** `journal.append`, `shards.acquire` or `shards.release`. */
  readonly op: string;
  /**
   * What it was about: for an append, its stream, the sequence number it expected and how many
   * events it held, as `show-hamlet@3+1`, and for a lease call, the lease, as `show/12`.
   */
  readonly target: string;
  /** Whether it reached the data. An applied call can still report failure. */
  readonly applied: boolean;
  /** Whether its answer was a success. */
  readonly ok: boolean;
  /**
   * `delivered`: its caller had the answer. `lost`: the reply was lost, and its caller never
   * heard. `disconnected`: its node was cut off on the way back, so its caller heard of a lost
   * connection. `closed`: its node's incarnation had ended, which had failed the call already.
   */
  readonly reply: 'delivered' | 'lost' | 'disconnected' | 'closed';
}

/** One stored event, as the journal held it when the run ended. */
export interface JournalEvent {
  /** The stream it's in. */
  readonly persistenceId: string;
  /** Its sequence number in the stream, from 1. */
  readonly seq: number;
  /** The event, as stored. */
  readonly event: JsonValue;
}

/** The journal as the run ended: every stored event, in offset order. */
export interface JournalEntry {
  /** Always `journal`. */
  readonly kind: 'journal';
  /** When the run ended, in ms of simulation time. Always the history's last entry. */
  readonly time: number;
  /** Every stored event, in offset order. */
  readonly events: readonly JournalEvent[];
}

/**
 * An entry of the scenario's own, added by code on a node with `SetupContext.note` (decision
 * 0049). Invariants should skip a `name` they don't know.
 */
export interface NoteEntry {
  /** Always `note`. */
  readonly kind: 'note';
  /** When it happened, in ms of simulation time. */
  readonly time: number;
  /** The node whose code added it. */
  readonly node: string;
  /** Which incarnation of the node, from 0. */
  readonly inc: number;
  /** What it records, as the scenario named it. */
  readonly name: string;
  /** What it says, as JSON. None if the scenario gave none. */
  readonly data?: JsonValue;
}

/**
 * An entry of the scenario's own, added by its world with `WorldContext.note` (decision 0057), at
 * simulation time and tied to no node. Invariants should skip a `name` they don't know.
 */
export interface WorldNoteEntry {
  /** Always `worldNote`. */
  readonly kind: 'worldNote';
  /** When it happened, in ms of simulation time. */
  readonly time: number;
  /** What it records, as the scenario named it. */
  readonly name: string;
  /** What it says, as JSON. None if the scenario gave none. */
  readonly data?: JsonValue;
}

/**
 * One entry in a run's history. A minor version can add kinds of entry, and fields to one
 * (decision 0039), so an invariant should skip a `kind` it doesn't know.
 */
export type HistoryEntry =
  | RunEntry
  | StartEntry
  | StopEntry
  | EventEntry
  | FaultEntry
  | InvokeEntry
  | SendEntry
  | CompleteEntry
  | DatabaseEntry
  | NoteEntry
  | WorldNoteEntry
  | JournalEntry;

/** A run's history: its entries, in the order they happened. Plain JSON. */
export type History = readonly HistoryEntry[];

const ENTITY = /^\/system\/sharding\/([^/]+)\/(\d+)\/([^/]+)$/;

/** An entity's place, read from its actor's path: its type, shard and id. */
export interface EntityPath {
  readonly type: string;
  readonly shard: number;
  readonly id: string;
}

/** The entity an actor path is, or `undefined` for any other actor. */
export function entityOf(path: string): EntityPath | undefined {
  const m = ENTITY.exec(path);
  if (m === null) return undefined;
  return { type: m[1] as string, shard: Number(m[2]), id: m[3] as string };
}

/** A JSON value from an event, as text: a string as it is, anything else as its JSON. */
export function text(value: JsonValue | undefined): string {
  return typeof value === 'string' ? value : JSON.stringify(value ?? null);
}

/** The history's `run` entry. */
export function runOf(history: History): RunEntry {
  const first = history[0];
  if (first?.kind !== 'run') throw new TypeError('a history starts with its run entry');
  return first;
}

const MAX_DEPTH = 32;

/**
 * `value` as JSON, for a history. A ref becomes `ref <where>`: an entity's as its location-free
 * path, a remote actor's as its address, uid and path, and a local one's with `self`, this node's
 * `<address>#<uid>`, before its path, so a ref reads the same on every node. An error becomes
 * `{ error, message }`. Anything else JSON can't hold becomes a string saying what it was.
 */
export function toJson(value: unknown, self: string, depth = 0): JsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'undefined') return null;
  if (typeof value !== 'object') return `<${typeof value}>`;
  return objectToJson(value, self, depth);
}

// An object as JSON, for toJson: a ref, an error, a list, or its own fields.
function objectToJson(value: object, self: string, depth: number): JsonValue {
  if (depth >= MAX_DEPTH) return '<deep>';
  if (isRef(value)) return `ref ${refPlace(value.path, self)}`;
  if (value instanceof Error) return { error: value.name, message: value.message };
  if (Array.isArray(value)) return value.map((v: unknown) => toJson(v, self, depth + 1));
  const out: Record<string, JsonValue> = {};
  for (const [key, v] of Object.entries(value)) {
    if (v === undefined || typeof v === 'function') continue;
    out[key] = toJson(v, self, depth + 1);
  }
  return out;
}

function isRef(value: object): value is { readonly path: string } {
  return (
    'tell' in value &&
    typeof value.tell === 'function' &&
    typeof (value as { readonly path?: unknown }).path === 'string'
  );
}

/** Where a ref points, the same from every node. */
export function refPlace(path: string, self: string): string {
  if (path.startsWith('/sharding/')) return path;
  if (path.startsWith('troupe://')) {
    const at = path.indexOf('@');
    return at === -1 ? path : path.slice(at + 1);
  }
  return `${self}${path}`;
}
