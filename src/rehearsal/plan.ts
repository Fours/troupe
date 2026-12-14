// Fault plans (decision 0034): a run's faults as plain JSON, in order of simulation time, so a plan
// prints, edits and shrinks. A seed draws one from the plan stream before the run starts, and a
// plan given explicitly replaces it. Every fault ends, and the last ends before the run's quiet
// tail, so `recovers` has time with no fault at all.

import { checkId, checkInt, checkKeys, describe } from '../checks.js';
import { jsonCopy, type JsonValue } from '../json.js';
import { checkRange, checkRate, draw, type Range } from './ranges.js';
import type { NetworkMode } from './network.js';
import { chanceOf, pick, type Chance } from './streams.js';

/** A node killed, as `kill -9` does, and started again as a new incarnation after `restartAfterMs`. */
export interface KillFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The node killed. */
  readonly kill: string;
  /** How long after the kill it starts again, in ms. */
  readonly restartAfterMs: number;
}

/** A node's process stopped for `ms`, as a long GC or a suspended VM does. Its clock goes on. */
export interface PauseFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The node paused. */
  readonly pause: string;
  /** How long it's paused, in ms. */
  readonly ms: number;
}

/**
 * A node leaving gracefully, handing its shards off, and starting again as a new incarnation
 * `rejoinAfterMs` after it began to leave, or once it has left if that takes longer.
 */
export interface LeaveFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The node that leaves. */
  readonly leave: string;
  /** How long after it begins to leave it starts again, in ms, at the soonest. */
  readonly rejoinAfterMs: number;
}

/** A spare node starting for the first time, and joining the cluster. It stays. */
export interface JoinFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The spare node that starts. */
  readonly join: string;
}

/** Frames between two sides lost or held, both ways or, with `oneWay`, from the first only. */
export interface PartitionFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The two sides, each a list of nodes. */
  readonly partition: readonly [readonly string[], readonly string[]];
  /** Only frames from the first side to the second are lost. Default both ways. */
  readonly oneWay?: true;
  /** How long the partition lasts, in ms. */
  readonly ms: number;
}

/** Every connection between two nodes reset, as a TCP reset does. */
export interface ResetFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The two nodes whose connections reset. */
  readonly reset: readonly [string, string];
}

/** The latency of everything to or from a node, or between it and `peer`, drawn from a range. */
export interface DelayFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The node whose links are slow. */
  readonly delay: string;
  /** Only the links between that node and this one. Default all of its links. */
  readonly peer?: string;
  /** The range each latency is drawn from, as `[min, max]` in ms. */
  readonly latencyMs: readonly [number, number];
  /** How long the delay lasts, in ms. */
  readonly ms: number;
}

/**
 * Up to `windowMs` added to each latency on a node's links, so frames on different connections
 * overtake each other, and with `within`, in chaos mode only, frames on one connection too.
 */
export interface ReorderFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The node whose links reorder. */
  readonly reorder: string;
  /** Only the links between that node and this one. Default all of its links. */
  readonly peer?: string;
  /** The most added to each latency, in ms. */
  readonly windowMs: number;
  /** Frames on one connection overtake each other too. Chaos mode only. */
  readonly within?: true;
  /** How long the reordering lasts, in ms. */
  readonly ms: number;
}

/** Single frames on a node's links lost, with chance `rate`. Chaos mode only. */
export interface LoseFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The node whose links lose frames. */
  readonly lose: string;
  /** Only the links between that node and this one. Default all of its links. */
  readonly peer?: string;
  /** The chance each frame is lost, from 0 to 1. */
  readonly rate: number;
  /** How long frames are lost, in ms. */
  readonly ms: number;
}

/** Frames on a node's links sent twice, with chance `rate`. Chaos mode only. */
export interface DuplicateFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The node whose links repeat frames. */
  readonly duplicate: string;
  /** Only the links between that node and this one. Default all of its links. */
  readonly peer?: string;
  /** The chance each frame is sent twice, from 0 to 1. */
  readonly rate: number;
  /** How long frames are repeated, in ms. */
  readonly ms: number;
}

/**
 * The database misbehaving for every node, or only `node`: `slow` draws latencies from
 * `latencyMs`, `hang` holds calls unanswered, `error` fails calls unapplied and `lostReplies`
 * applies them and loses the answer, each with chance `rate`.
 */
export type DiskFault =
  | {
      readonly at: number;
      readonly disk: 'slow';
      readonly node?: string;
      readonly latencyMs: readonly [number, number];
      readonly ms: number;
    }
  | { readonly at: number; readonly disk: 'hang'; readonly node?: string; readonly ms: number }
  | {
      readonly at: number;
      readonly disk: 'error' | 'lostReplies';
      readonly node?: string;
      readonly rate: number;
      readonly ms: number;
    };

/** A node cut off from the database, every incarnation of it. */
export interface CutFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The node cut off. */
  readonly cut: string;
  /** How long it's cut off, in ms. */
  readonly ms: number;
}

/** The database's wall clock jumped `jump` ms forward, for good. */
export interface JumpFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** How far the clock jumps forward, in ms. */
  readonly jump: number;
}

/** A node's clock running `ppm` parts per million fast, or slow if negative, for `ms`. */
export interface DriftFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** The node whose clock drifts. */
  readonly drift: string;
  /** How fast its clock runs, in parts per million: positive is fast, negative slow. */
  readonly ppm: number;
  /** How long the drift lasts, in ms. */
  readonly ms: number;
}

/**
 * A fault of the scenario's own, of a kind its `faults.own` declares, on one node for `ms`
 * (decision 0049). Rehearsal draws, shrinks and replays it with its own faults, and code on the
 * node hears it through `SetupContext.faults`.
 */
export interface OwnFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** Its kind's name, as the scenario's `faults.own` declares it. */
  readonly own: string;
  /** The node it lands on. */
  readonly node: string;
  /** How long it lasts, in ms. */
  readonly ms: number;
  /** Its payload, as its kind's `draw` gave it. None if the kind has no `draw`. */
  readonly data?: JsonValue;
}

/**
 * A fault of the scenario's own that lands on its world rather than on a node, of a kind its
 * `faults.own` declares with `world: true`, for `ms` (decision 0057). The world hears it through
 * `WorldContext.faults`, whatever happens to the nodes.
 */
export interface WorldFault {
  /** When it begins, in ms of simulation time. */
  readonly at: number;
  /** Its kind's name, as the scenario's `faults.own` declares it. */
  readonly world: string;
  /** How long it lasts, in ms. */
  readonly ms: number;
  /** Its payload, as its kind's `draw` gave it. None if the kind has no `draw`. */
  readonly data?: JsonValue;
}

/**
 * One fault in a plan, starting at simulation time `at`. A minor version can add kinds of fault
 * (decision 0039), so code that reads a plan should skip one it doesn't know.
 */
export type Fault =
  | KillFault
  | PauseFault
  | LeaveFault
  | JoinFault
  | PartitionFault
  | ResetFault
  | DelayFault
  | ReorderFault
  | LoseFault
  | DuplicateFault
  | DiskFault
  | CutFault
  | JumpFault
  | DriftFault
  | OwnFault
  | WorldFault;

/** Faults, in order of simulation time. Plain JSON, so it prints, edits and shrinks. */
export type FaultPlan = readonly Fault[];

/**
 * Every kind of fault, by the name a plan's `only` option uses. A minor version can add kinds
 * (decision 0039).
 */
export type FaultKind =
  | 'kill'
  | 'pause'
  | 'leave'
  | 'join'
  | 'partition'
  | 'reset'
  | 'delay'
  | 'reorder'
  | 'lose'
  | 'duplicate'
  | 'slow'
  | 'hang'
  | 'error'
  | 'lostReplies'
  | 'cut'
  | 'jump'
  | 'drift';

/** A kind of fault of the scenario's own, as `faults.own` declares it (decision 0049). */
export interface OwnFaultOptions {
  /** The nodes it can land on, hosts or clients. Default every host. Not with `world`. */
  nodes?: readonly string[];
  /**
   * Whether it lands on the scenario's world rather than on a node, as a radio's fade or a points
   * motor's failure would (decision 0057). In a plan it's then `{ at, world, ms, data }`, with
   * the kind's name as `world`, and the world hears it through `WorldContext.faults`. Needs the
   * scenario's `world`. Default false.
   */
  world?: boolean;
  /** How many times as often as one built-in kind it's drawn, from 1 to 100. Default 1. */
  weight?: number;
  /** The range each one's length is drawn from, in ms. Default the scenario's `lastingMs`. */
  lastingMs?: readonly [number, number];
  /**
   * Draws each one's payload, a JSON value, from the plan stream. Draw only from `chance`, so a
   * seed draws the same plan every time. Default none, and the fault has no `data`.
   */
  draw?: (chance: Chance) => JsonValue;
}

/** Which faults a scenario's seeds draw, and how often. */
export interface FaultOptions {
  /** Kills, pauses, leaves, and joins of spare nodes. Default false. */
  nodes?: boolean;
  /** Clocks that drift, and the database's clock jumping. Default false. */
  clocks?: boolean;
  /**
   * Partitions, resets, delay and reordering. `chaos` puts the network in chaos mode, which adds
   * lost and repeated frames and reordering within a connection (decision 0035). `true` is
   * `contract`. Default false, which is contract mode with no network faults.
   */
  network?: boolean | NetworkMode;
  /** Slow spells, hangs, errors and lost replies at the database, and nodes cut off from it. */
  disks?: boolean;
  /** Draws only these built-in kinds, in place of the groups above. */
  only?: readonly FaultKind[];
  /**
   * Kinds of fault of the scenario's own, by name, drawn beside the built-in ones whenever
   * they're declared, whatever `only` says (decision 0049). A name can't be a built-in kind's.
   */
  own?: Readonly<Record<string, OwnFaultOptions>>;
  /** How many faults start a minute, on average. Default 6. */
  perMinute?: number;
  /** How many faults can be under way at once. Default 2. */
  concurrent?: number;
  /** The range each fault's length is drawn from, in ms. Default `[1_000, 8_000]`. */
  lastingMs?: readonly [number, number];
}

/** A scenario's fault options, checked. */
export interface CheckedFaults {
  readonly mode: NetworkMode;
  readonly kinds: readonly FaultKind[];
  readonly perMinute: number;
  readonly concurrent: number;
  readonly lasting: Range;
  /** The scenario's own kinds, by name, in the order they were declared. */
  readonly own: ReadonlyMap<string, CheckedOwn>;
}

/** One of the scenario's own kinds, checked. */
export interface CheckedOwn {
  /** Where it lands: none for a kind that lands on the world. */
  readonly nodes: readonly string[];
  readonly world: boolean;
  readonly weight: number;
  readonly lasting: Range | undefined;
  readonly draw: ((chance: Chance) => JsonValue) | undefined;
}

/** What a plan is checked against: the scenario's names, mode and time. */
export interface PlanWorld {
  /** Nodes that host shards, spares included. */
  readonly hosts: readonly string[];
  /** Hosts that start only when a plan joins them. */
  readonly spares: readonly string[];
  /** Nodes that route and run the workload, and host nothing. */
  readonly clients: readonly string[];
  readonly mode: NetworkMode;
  /** When the quiet tail begins: every fault must end by then. */
  readonly quietFrom: number;
  /** The largest jump of the database's clock a drawn plan makes. */
  readonly maxJumpMs: number;
  /** The nodes each of the scenario's own kinds can land on, by its name, but those on the world. */
  readonly own: ReadonlyMap<string, readonly string[]>;
  /** The scenario's own kinds that land on its world (decision 0057). */
  readonly worldKinds: ReadonlySet<string>;
}

const KINDS: readonly FaultKind[] = [
  'kill',
  'pause',
  'leave',
  'join',
  'partition',
  'reset',
  'delay',
  'reorder',
  'lose',
  'duplicate',
  'slow',
  'hang',
  'error',
  'lostReplies',
  'cut',
  'jump',
  'drift',
];
const CHAOS_ONLY = new Set<FaultKind>(['lose', 'duplicate']);
const GROUPS = {
  nodes: ['kill', 'pause', 'leave', 'join'],
  clocks: ['drift', 'jump'],
  network: ['partition', 'reset', 'delay', 'reorder', 'lose', 'duplicate'],
  disks: ['slow', 'hang', 'error', 'lostReplies', 'cut'],
} as const satisfies Record<string, readonly FaultKind[]>;
const FAULT_OPTIONS = new Set([
  'nodes',
  'clocks',
  'network',
  'disks',
  'only',
  'perMinute',
  'concurrent',
  'lastingMs',
  'own',
]);
const OWN_OPTIONS = new Set(['nodes', 'world', 'weight', 'lastingMs', 'draw']);
const DISKS = new Set(['slow', 'hang', 'error', 'lostReplies']);
const MAX_DRIFT_PPM = 100_000;

// The key that names each kind, and the keys each may have.
const SHAPES: Readonly<Record<string, readonly string[]>> = {
  kill: ['restartAfterMs'],
  pause: ['ms'],
  leave: ['rejoinAfterMs'],
  join: [],
  partition: ['oneWay', 'ms'],
  reset: [],
  delay: ['peer', 'latencyMs', 'ms'],
  reorder: ['peer', 'windowMs', 'within', 'ms'],
  lose: ['peer', 'rate', 'ms'],
  duplicate: ['peer', 'rate', 'ms'],
  disk: ['node', 'latencyMs', 'rate', 'ms'],
  cut: ['ms'],
  jump: [],
  drift: ['ppm', 'ms'],
  own: ['node', 'ms', 'data'],
  world: ['ms', 'data'],
};

/** The scenario's nodes, which its own kinds of fault are checked against. */
export interface FaultNames {
  /** Nodes that host shards, spares included. */
  readonly hosts: readonly string[];
  readonly spares: readonly string[];
  readonly clients: readonly string[];
  /** Whether the scenario has a world, which an own kind can land on (decision 0057). */
  readonly world: boolean;
}

/**
 * Checks a scenario's `faults` option.
 * @throws TypeError for options that can't be used.
 */
export function checkFaults(opts: FaultOptions = {}, names: FaultNames): CheckedFaults {
  checkKeys(opts, FAULT_OPTIONS, 'scenario: faults');
  const mode = checkGroups(opts);
  const spares = names.spares.length;
  const kinds =
    opts.only === undefined ? groupKinds(opts, mode, spares) : checkOnly(opts.only, mode, spares);
  const rates = checkRates(opts);
  return { mode, kinds, ...rates, own: checkOwnKinds(opts.own, names) };
}

// The scenario's own kinds (decision 0049), each checked in the order its options are listed.
function checkOwnKinds(own: unknown, names: FaultNames): ReadonlyMap<string, CheckedOwn> {
  const checked = new Map<string, CheckedOwn>();
  if (own === undefined) return checked;
  if (typeof own !== 'object' || own === null || Array.isArray(own)) {
    throw new TypeError(
      `scenario: faults.own must be an object of fault kinds by name, got ${describe(own)}`,
    );
  }
  for (const [name, raw] of Object.entries(own)) {
    const where = `scenario: faults.own.${name}`;
    checkId(name, "scenario: faults.own: a kind's name");
    if ((KINDS as readonly string[]).includes(name) || name in SHAPES || name === 'disk') {
      throw new TypeError(`${where}: ${name} is a built-in kind of fault`);
    }
    checked.set(name, checkOwnKind(raw, where, names));
  }
  return checked;
}

function checkOwnKind(raw: unknown, where: string, names: FaultNames): CheckedOwn {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new TypeError(`${where} must be an object, got ${describe(raw)}`);
  }
  checkKeys(raw, OWN_OPTIONS, where);
  const o = raw as OwnFaultOptions;
  const world = checkOwnWorld(o, where, names);
  const nodes = world
    ? []
    : o.nodes === undefined
      ? names.hosts
      : checkOwnNodes(o.nodes, where, names);
  const weight = o.weight ?? 1;
  checkInt(weight, `${where}.weight`);
  if (weight > 100)
    throw new TypeError(`${where}.weight must be at most 100, got ${String(weight)}`);
  let lasting: Range | undefined;
  if (o.lastingMs !== undefined) {
    lasting = checkRange(o.lastingMs, `${where}.lastingMs`);
    if (lasting[0] < 1) throw new TypeError(`${where}.lastingMs must start at 1 ms or more`);
  }
  const drawn: unknown = o.draw;
  if (drawn !== undefined && typeof drawn !== 'function') {
    throw new TypeError(`${where}.draw must be a function, got ${describe(drawn)}`);
  }
  return { nodes, world, weight, lasting, draw: o.draw };
}

// Whether an own kind lands on the world: only with a world, and never with nodes as well.
function checkOwnWorld(o: OwnFaultOptions, where: string, names: FaultNames): boolean {
  const world: unknown = o.world;
  if (world === undefined || world === false) return false;
  if (world !== true)
    throw new TypeError(`${where}.world must be a boolean, got ${describe(world)}`);
  if (o.nodes !== undefined) {
    throw new TypeError(`${where} lands on the world, so it can't have nodes as well`);
  }
  if (!names.world) {
    throw new TypeError(`${where} lands on the world, and the scenario has no world`);
  }
  return true;
}

// The nodes an own kind can land on: a non-empty list of the scenario's nodes, each once.
function checkOwnNodes(value: unknown, where: string, names: FaultNames): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError(`${where}.nodes must be a non-empty list of nodes, got ${describe(value)}`);
  }
  const everyone = [...names.hosts, ...names.clients];
  const nodes = (value as unknown[]).map((n, i) =>
    oneOf(n, everyone, `${where}.nodes[${String(i)}]`, 'a node'),
  );
  const twice = nodes.find((n, i) => nodes.indexOf(n) !== i);
  if (twice !== undefined) throw new TypeError(`${where}.nodes names ${twice} more than once`);
  return nodes;
}

// The groups' switches, and the network's mode, which `network` sets.
function checkGroups(opts: FaultOptions): NetworkMode {
  for (const name of ['nodes', 'clocks', 'disks'] as const) {
    const value: unknown = opts[name];
    if (value !== undefined && typeof value !== 'boolean') {
      throw new TypeError(`scenario: faults.${name} must be a boolean, got ${describe(value)}`);
    }
  }
  const network: unknown = opts.network;
  if (
    network !== undefined &&
    typeof network !== 'boolean' &&
    network !== 'contract' &&
    network !== 'chaos'
  ) {
    throw new TypeError(
      `scenario: faults.network must be a boolean, "contract" or "chaos", got ${describe(network)}`,
    );
  }
  return network === 'chaos' ? 'chaos' : 'contract';
}

// The kinds the groups switched on draw, in GROUPS' order, which is the order seeds pick from:
// without those that need chaos mode in contract mode, or joins with no spare to join.
function groupKinds(opts: FaultOptions, mode: NetworkMode, spares: number): FaultKind[] {
  const on: Record<keyof typeof GROUPS, boolean> = {
    nodes: opts.nodes === true,
    clocks: opts.clocks === true,
    network: opts.network !== undefined && opts.network !== false,
    disks: opts.disks === true,
  };
  return (Object.keys(GROUPS) as (keyof typeof GROUPS)[])
    .flatMap((group) => (on[group] ? GROUPS[group] : []))
    .filter((k) => (mode === 'chaos' || !CHAOS_ONLY.has(k)) && (k !== 'join' || spares > 0));
}

// The kinds `only` names, in KINDS' order.
function checkOnly(only: unknown, mode: NetworkMode, spares: number): FaultKind[] {
  if (!Array.isArray(only)) {
    throw new TypeError(
      `scenario: faults.only must be a list of fault kinds, got ${describe(only)}`,
    );
  }
  for (const kind of only as unknown[]) {
    if (typeof kind !== 'string' || !(KINDS as readonly string[]).includes(kind)) {
      throw new TypeError(`scenario: faults.only: no fault kind ${describe(kind)}`);
    }
    if (mode === 'contract' && CHAOS_ONLY.has(kind as FaultKind)) {
      throw new TypeError(`scenario: faults.only: ${kind} needs faults.network "chaos"`);
    }
    if (kind === 'join' && spares === 0) {
      throw new TypeError('scenario: faults.only: join needs spares');
    }
  }
  return KINDS.filter((k) => (only as unknown[]).includes(k));
}

// How often faults start, how many at once, and how long each lasts.
function checkRates(
  opts: FaultOptions,
): Pick<CheckedFaults, 'perMinute' | 'concurrent' | 'lasting'> {
  const { perMinute = 6, concurrent = 2 } = opts;
  if (typeof perMinute !== 'number' || !(perMinute > 0 && perMinute <= 600)) {
    throw new TypeError(
      `scenario: faults.perMinute must be a number above 0 and at most 600, got ${describe(perMinute)}`,
    );
  }
  checkInt(concurrent, 'scenario: faults.concurrent');
  const lasting = checkRange(opts.lastingMs ?? [1_000, 8_000], 'scenario: faults.lastingMs');
  if (lasting[0] < 1) throw new TypeError('scenario: faults.lastingMs must start at 1 ms or more');
  return { perMinute, concurrent, lasting };
}

/**
 * The kind of a fault, by the key that names it: `own` for any of the scenario's own, on a node
 * or on the world.
 */
export function kindOf(fault: Fault): FaultKind | 'own' {
  if ('disk' in fault) return fault.disk;
  if ('own' in fault || 'world' in fault) return 'own';
  for (const key of Object.keys(fault)) {
    if (key !== 'at' && key in SHAPES) return key as FaultKind;
  }
  // checkPlan has already made sure every fault has a kind.
  throw new TypeError('no kind');
}

/** When a fault has ended: its node back, its link healed, its spell over. */
export function endOf(fault: Fault): number {
  if ('ms' in fault) return fault.at + fault.ms;
  if ('restartAfterMs' in fault) return fault.at + fault.restartAfterMs;
  if ('rejoinAfterMs' in fault) return fault.at + fault.rejoinAfterMs;
  return fault.at;
}

/**
 * Checks a plan given to a run, and returns a copy with its keys in one order, so it prints the
 * same way however it was written.
 * @throws TypeError for a plan that can't be run: unknown kinds, nodes or keys, faults out of
 * order, a fault that runs into the quiet tail, or one that needs chaos mode in contract mode.
 */
export function checkPlan(plan: unknown, world: PlanWorld): FaultPlan {
  if (!Array.isArray(plan))
    throw new TypeError(`plan must be a list of faults, got ${describe(plan)}`);
  const everyone = [...world.hosts, ...world.clients];
  let last = 0;
  return (plan as unknown[]).map((raw, i) => {
    const where = `plan[${String(i)}]`;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new TypeError(`${where} must be a fault, got ${describe(raw)}`);
    }
    const f = raw as Record<string, unknown>;
    const names = Object.keys(f).filter((k) => k in SHAPES);
    if (names.length !== 1) {
      throw new TypeError(
        `${where} must name one kind of fault, such as kill or partition, got ${names.length === 0 ? 'none' : names.join(' and ')}`,
      );
    }
    const name = names[0] as string;
    checkKeys(f, new Set(['at', name, ...(SHAPES[name] ?? [])]), where);
    checkInt(f.at, `${where}.at`, { min: 0 });
    const at = f.at as number;
    if (at < last) {
      throw new TypeError(
        `${where}.at must be no earlier than the fault before it, ${String(last)}`,
      );
    }
    last = at;
    const fault = checkFault(f, name, at, where, world, everyone);
    const end = endOf(fault);
    if (end > world.quietFrom) {
      throw new TypeError(
        `${where} must end by ${String(world.quietFrom)}, when the quiet tail begins, but ends at ${String(end)}`,
      );
    }
    return fault;
  });
}

// One fault being checked: its keys, its time and place in the plan, and what it's checked
// against.
interface FaultCheck {
  readonly f: Record<string, unknown>;
  readonly at: number;
  readonly where: string;
  readonly world: PlanWorld;
  readonly everyone: readonly string[];
}

function checkFault(
  f: Record<string, unknown>,
  name: string,
  at: number,
  where: string,
  world: PlanWorld,
  everyone: readonly string[],
): Fault {
  // checkPlan has made sure `name` is one of SHAPES' keys, and FAULT_CHECKS has them all.
  const check = FAULT_CHECKS[name] as (c: FaultCheck) => Fault;
  return check({ f, at, where, world, everyone });
}

// Each kind's check, by the key that names it. Each checks its keys in the order they're listed,
// so a fault with two bad keys always names the same one.
const FAULT_CHECKS: Readonly<Record<string, (c: FaultCheck) => Fault>> = {
  kill: (c) => ({ at: c.at, kill: host(c, 'kill'), restartAfterMs: msOf(c, 'restartAfterMs') }),
  pause: (c) => ({ at: c.at, pause: host(c, 'pause'), ms: msOf(c, 'ms') }),
  leave: (c) => ({ at: c.at, leave: host(c, 'leave'), rejoinAfterMs: msOf(c, 'rejoinAfterMs') }),
  join: (c) => ({ at: c.at, join: oneOf(c.f.join, c.world.spares, `${c.where}.join`, 'a spare') }),
  partition: checkPartition,
  reset: checkReset,
  delay: (c) => {
    const node = anyone(c, c.f.delay, 'delay');
    const latencyMs = checkRange(c.f.latencyMs, `${c.where}.latencyMs`);
    return { at: c.at, delay: node, ...peerOf(c, node), latencyMs, ms: msOf(c, 'ms') };
  },
  reorder: checkReorder,
  lose: (c) => {
    const { node, rate, peer } = checkLossy(c, 'lose');
    return { at: c.at, lose: node, ...peer, rate, ms: msOf(c, 'ms') };
  },
  duplicate: (c) => {
    const { node, rate, peer } = checkLossy(c, 'duplicate');
    return { at: c.at, duplicate: node, ...peer, rate, ms: msOf(c, 'ms') };
  },
  disk: checkDisk,
  cut: (c) => ({ at: c.at, cut: anyone(c, c.f.cut, 'cut'), ms: msOf(c, 'ms') }),
  jump: (c) => {
    checkInt(c.f.jump, `${c.where}.jump`);
    return { at: c.at, jump: c.f.jump as number };
  },
  drift: (c) => {
    const ppm = c.f.ppm;
    checkInt(ppm, `${c.where}.ppm`, { min: -MAX_DRIFT_PPM });
    if ((ppm as number) > MAX_DRIFT_PPM) {
      throw new TypeError(
        `${c.where}.ppm must be at most ${String(MAX_DRIFT_PPM)}, got ${String(ppm)}`,
      );
    }
    return { at: c.at, drift: host(c, 'drift'), ppm: ppm as number, ms: msOf(c, 'ms') };
  },
  own: checkOwn,
  world: checkWorld,
};

// One of the scenario's own faults on its world: a kind it declared to land there.
function checkWorld(c: FaultCheck): WorldFault {
  const name = c.f.world;
  if (typeof name !== 'string' || !c.world.worldKinds.has(name)) {
    const declared = [...c.world.worldKinds];
    throw new TypeError(
      `${c.where}.world must be one of the scenario's own kinds of fault that land on its world, ${declared.length === 0 ? 'which it has none of' : `one of ${declared.join(', ')}`}; got ${describe(name)}`,
    );
  }
  const ms = msOf(c, 'ms');
  if (c.f.data === undefined) return { at: c.at, world: name, ms };
  return { at: c.at, world: name, ms, data: ownData(c.f.data, `${c.where}.data`) };
}

// One of the scenario's own faults: a kind it declared, on a node that kind can land on, with a
// payload that's JSON, copied so the plan can't change under the run.
function checkOwn(c: FaultCheck): OwnFault {
  const name = c.f.own;
  const nodes = typeof name === 'string' ? c.world.own.get(name) : undefined;
  if (typeof name === 'string' && c.world.worldKinds.has(name)) {
    throw new TypeError(
      `${c.where}: ${name} lands on the scenario's world, so it's written { at, world: '${name}', ms }`,
    );
  }
  if (nodes === undefined) {
    const declared = [...c.world.own.keys()];
    throw new TypeError(
      `${c.where}.own must be one of the scenario's own kinds of fault, ${declared.length === 0 ? 'which it has none of' : `one of ${declared.join(', ')}`}; got ${describe(name)}`,
    );
  }
  const node = c.f.node;
  if (typeof node !== 'string' || !nodes.includes(node)) {
    throw new TypeError(
      `${c.where}.node must be a node ${String(name)} can land on, one of ${nodes.join(', ')}; got ${describe(node)}`,
    );
  }
  const ms = msOf(c, 'ms');
  if (c.f.data === undefined) return { at: c.at, own: name as string, node, ms };
  return { at: c.at, own: name as string, node, ms, data: ownData(c.f.data, `${c.where}.data`) };
}

// An own fault's payload, as a copy, or a TypeError saying where it stops being JSON.
function ownData(value: unknown, what: string): JsonValue {
  const copy = jsonCopy(value, {});
  if (!copy.ok) throw new TypeError(`${what} must be a JSON value: ${copy.problem}`);
  return copy.value;
}

// The host a fault's `key` names.
function host(c: FaultCheck, key: string): string {
  return oneOf(c.f[key], c.world.hosts, `${c.where}.${key}`, 'a host');
}

// A node of the scenario, host or client, that `value`, at `what` in the fault, names.
function anyone(c: FaultCheck, value: unknown, what: string): string {
  return oneOf(value, c.everyone, `${c.where}.${what}`, 'a node');
}

// A fault's `key`, a positive integer of ms.
function msOf(c: FaultCheck, key: string): number {
  checkInt(c.f[key], `${c.where}.${key}`);
  return c.f[key] as number;
}

// A link fault's `peer`, if it names one: another node than the fault's own.
function peerOf(c: FaultCheck, node: string): { peer?: string } {
  if (c.f.peer === undefined) return {};
  const p = anyone(c, c.f.peer, 'peer');
  if (p === node) throw new TypeError(`${c.where}.peer must be another node than ${node}`);
  return { peer: p };
}

function needsChaos(c: FaultCheck, what: string): void {
  if (c.world.mode !== 'chaos') {
    throw new TypeError(`${c.where}: ${what} needs the network in chaos mode`);
  }
}

function checkPartition(c: FaultCheck): PartitionFault {
  const sides = c.f.partition;
  if (!Array.isArray(sides) || sides.length !== 2) {
    throw new TypeError(`${c.where}.partition must be two lists of nodes, got ${describe(sides)}`);
  }
  const [a, b] = (sides as unknown[]).map((side, s) => checkSide(c, side, s)) as [
    string[],
    string[],
  ];
  const shared = a.find((n) => b.includes(n));
  if (shared !== undefined || new Set(a).size < a.length || new Set(b).size < b.length) {
    throw new TypeError(`${c.where}.partition names ${shared ?? 'a node'} more than once`);
  }
  if (c.f.oneWay !== undefined && c.f.oneWay !== true) {
    throw new TypeError(`${c.where}.oneWay must be true or absent, got ${describe(c.f.oneWay)}`);
  }
  return {
    at: c.at,
    partition: [a, b],
    ...(c.f.oneWay === true ? { oneWay: true as const } : {}),
    ms: msOf(c, 'ms'),
  };
}

// One side of a partition, the `s`th: a non-empty list of nodes.
function checkSide(c: FaultCheck, side: unknown, s: number): string[] {
  if (!Array.isArray(side) || side.length === 0) {
    throw new TypeError(`${c.where}.partition[${String(s)}] must be a non-empty list of nodes`);
  }
  return (side as unknown[]).map((n, j) => anyone(c, n, `partition[${String(s)}][${String(j)}]`));
}

function checkReset(c: FaultCheck): ResetFault {
  const pair = c.f.reset;
  if (!Array.isArray(pair) || pair.length !== 2) {
    throw new TypeError(`${c.where}.reset must be two nodes, got ${describe(pair)}`);
  }
  const a = anyone(c, pair[0], 'reset[0]');
  const b = anyone(c, pair[1], 'reset[1]');
  if (a === b) throw new TypeError(`${c.where}.reset must name two different nodes`);
  return { at: c.at, reset: [a, b] };
}

function checkReorder(c: FaultCheck): ReorderFault {
  const node = anyone(c, c.f.reorder, 'reorder');
  const windowMs = msOf(c, 'windowMs');
  if (c.f.within !== undefined && c.f.within !== true) {
    throw new TypeError(`${c.where}.within must be true or absent, got ${describe(c.f.within)}`);
  }
  if (c.f.within === true) needsChaos(c, 'reordering within a connection');
  return {
    at: c.at,
    reorder: node,
    ...peerOf(c, node),
    windowMs,
    ...(c.f.within === true ? { within: true as const } : {}),
    ms: msOf(c, 'ms'),
  };
}

// What a lose or duplicate fault shares: chaos mode, a node, a rate and maybe a peer.
function checkLossy(
  c: FaultCheck,
  name: 'lose' | 'duplicate',
): { node: string; rate: number; peer: { peer?: string } } {
  needsChaos(c, name);
  const node = anyone(c, c.f[name], name);
  const rate = checkRate(c.f.rate, `${c.where}.rate`);
  return { node, rate, peer: peerOf(c, node) };
}

function checkDisk(c: FaultCheck): DiskFault {
  const disk = c.f.disk;
  if (typeof disk !== 'string' || !DISKS.has(disk)) {
    throw new TypeError(
      `${c.where}.disk must be "slow", "hang", "error" or "lostReplies", got ${describe(disk)}`,
    );
  }
  const node = c.f.node === undefined ? {} : { node: anyone(c, c.f.node, 'node') };
  const allowed = new Set(['at', 'disk', 'node', 'ms']);
  if (disk === 'slow') allowed.add('latencyMs');
  if (disk === 'error' || disk === 'lostReplies') allowed.add('rate');
  checkKeys(c.f, allowed, c.where);
  if (disk === 'slow') {
    return {
      at: c.at,
      disk,
      ...node,
      latencyMs: checkRange(c.f.latencyMs, `${c.where}.latencyMs`),
      ms: msOf(c, 'ms'),
    };
  }
  if (disk === 'hang') return { at: c.at, disk, ...node, ms: msOf(c, 'ms') };
  return {
    at: c.at,
    disk: disk as 'error' | 'lostReplies',
    ...node,
    rate: checkRate(c.f.rate, `${c.where}.rate`),
    ms: msOf(c, 'ms'),
  };
}

function oneOf(value: unknown, names: readonly string[], what: string, kind: string): string {
  if (typeof value !== 'string' || !names.includes(value)) {
    throw new TypeError(
      `${what} must be ${kind} of the scenario, one of ${names.join(', ')}; got ${describe(value)}`,
    );
  }
  return value;
}

// What drawing knows of each host as it goes: when its node fault ends, and whether it's joined.
interface HostState {
  busyUntil: number;
  joined: boolean;
}

// What drawing one fault, at `t`, needs. Every draw comes from `random`, the plan stream, in an
// order that must never change: a seed's plan is what each draw gave, in turn.
interface Drawing {
  readonly random: () => number;
  readonly t: number;
  readonly world: PlanWorld;
  readonly hosts: Map<string, HostState>;
  /** A fault's length: drawn from the scenario's range, and cut to end by the quiet tail. */
  readonly lasting: () => number;
  /** How long until the quiet tail, which every fault must end by. */
  readonly room: number;
}

/**
 * Draws a plan from the plan stream: faults of the scenario's kinds, about `perMinute` a minute,
 * at most `concurrent` at once, and every one ended by the quiet tail. A node fault never lands
 * on a host that's already under one, and never leaves no host free of one, so the cluster
 * always has somewhere to run, unless there's only one host (decision 0049). The scenario's own
 * kinds are picked beside the built-in ones, each `weight` times over, and a scenario with none
 * draws the plans it always did.
 */
export function drawPlan(random: () => number, world: PlanWorld, faults: CheckedFaults): FaultPlan {
  const plan: Fault[] = [];
  // Built-in kinds first, in their order, so a scenario with no kinds of its own picks as before.
  const choices: readonly Choice[] = [
    ...faults.kinds,
    ...[...faults.own.keys()].flatMap((own) =>
      Array.from({ length: faults.own.get(own)?.weight ?? 1 }, () => ({ own })),
    ),
  ];
  if (choices.length === 0) return plan;
  const hosts = new Map<string, HostState>(
    world.hosts.map((h) => [h, { busyUntil: 0, joined: !world.spares.includes(h) }]),
  );
  const meanGap = 60_000 / faults.perMinute;
  const ends: number[] = [];
  let t = 0;
  for (;;) {
    t = whenRoom(ends, t + draw(random, [1, Math.max(1, Math.round(2 * meanGap))]), faults);
    if (t >= world.quietFrom) return plan;
    const room = world.quietFrom - t;
    const lasting = (): number => Math.min(room, draw(random, faults.lasting));
    const choice = pick(random, choices);
    const d: Drawing = { random, t, world, hosts, lasting, room };
    const fault =
      typeof choice === 'string' ? DRAWERS[choice](d) : drawOwn(d, choice.own, faults.own);
    if (fault === undefined) continue;
    plan.push(fault);
    const end = endOf(fault);
    if (end > t) ends.push(end);
  }
}

// The first time from `from` on when fewer than `concurrent` faults are under way. `ends` holds
// when each fault drawn so far ends, and loses those that have.
function whenRoom(ends: number[], from: number, faults: CheckedFaults): number {
  let t = from;
  for (;;) {
    const still = ends.filter((end) => end > t);
    ends.length = 0;
    ends.push(...still);
    if (ends.length < faults.concurrent) return t;
    t = Math.min(...ends);
  }
}

// What drawPlan picks from: a built-in kind, or one of the scenario's own by its name.
type Choice = FaultKind | { readonly own: string };

// One of the scenario's own faults: on a node its kind can land on that's running, for a length
// from its own range if it has one, with a payload from its `draw`. Drawn in that order, which
// must never change. A kind on the world has no node to draw (decision 0057).
function drawOwn(
  d: Drawing,
  name: string,
  own: ReadonlyMap<string, CheckedOwn>,
): OwnFault | WorldFault | undefined {
  // drawPlan picks only names that are in `own`.
  const kind = own.get(name) as CheckedOwn;
  if (kind.world) return drawWorld(d, name, kind);
  const up = kind.nodes.filter((n) => d.world.clients.includes(n) || d.hosts.get(n)?.joined);
  if (up.length === 0) return undefined;
  const node = pick(d.random, up);
  const ms =
    kind.lasting === undefined ? d.lasting() : Math.min(d.room, draw(d.random, kind.lasting));
  if (kind.draw === undefined) return { at: d.t, own: name, node, ms };
  const data = kind.draw(chanceOf(d.random));
  return {
    at: d.t,
    own: name,
    node,
    ms,
    data: ownData(data, `scenario: faults.own.${name}.draw's result`),
  };
}

// One of the scenario's own faults on its world: its length, then its payload, as on a node.
function drawWorld(d: Drawing, name: string, kind: CheckedOwn): WorldFault {
  const ms =
    kind.lasting === undefined ? d.lasting() : Math.min(d.room, draw(d.random, kind.lasting));
  if (kind.draw === undefined) return { at: d.t, world: name, ms };
  const data = ownData(kind.draw(chanceOf(d.random)), `scenario: faults.own.${name}.draw's result`);
  return { at: d.t, world: name, ms, data };
}

// Each kind's drawing. One returns undefined when the kind has nowhere to land at `t`, such as a
// node fault with no host to spare.
const DRAWERS: Readonly<Record<FaultKind, (d: Drawing) => Fault | undefined>> = {
  kill: (d) => drawNodeFault(d, 'kill'),
  pause: (d) => drawNodeFault(d, 'pause'),
  leave: (d) => drawNodeFault(d, 'leave'),
  drift: (d) => drawNodeFault(d, 'drift'),
  cut: (d) => drawNodeFault(d, 'cut'),
  join: drawJoin,
  partition: drawPartition,
  reset: drawReset,
  delay: (d) => drawLinkFault(d, 'delay'),
  reorder: (d) => drawLinkFault(d, 'reorder'),
  lose: (d) => drawLinkFault(d, 'lose'),
  duplicate: (d) => drawLinkFault(d, 'duplicate'),
  slow: (d) => drawDiskFault(d, 'slow'),
  hang: (d) => drawDiskFault(d, 'hang'),
  error: (d) => drawDiskFault(d, 'error'),
  lostReplies: (d) => drawDiskFault(d, 'lostReplies'),
  jump: (d) => ({
    at: d.t,
    jump: draw(d.random, [Math.min(100, d.world.maxJumpMs), d.world.maxJumpMs]),
  }),
};

function joined(d: Drawing): string[] {
  return [...d.hosts].filter(([, s]) => s.joined).map(([h]) => h);
}

// Every node a network or disk fault can name: the hosts that have joined, and the clients.
function reach(d: Drawing): string[] {
  return [...joined(d), ...d.world.clients];
}

// A fault on one host: one that's free of node faults, as long as another stays free. With only
// one host there's nowhere else to run anyway, so it can land there (decision 0049).
function drawNodeFault(
  d: Drawing,
  kind: 'kill' | 'pause' | 'leave' | 'drift' | 'cut',
): Fault | undefined {
  const free = joined(d).filter((h) => (d.hosts.get(h)?.busyUntil ?? 0) <= d.t);
  if (free.length < (d.world.hosts.length > 1 ? 2 : 1)) return undefined;
  const node = pick(d.random, free);
  const ms = d.lasting();
  const state = d.hosts.get(node);
  if (state !== undefined) state.busyUntil = d.t + ms;
  switch (kind) {
    case 'kill':
      return { at: d.t, kill: node, restartAfterMs: ms };
    case 'pause':
      return { at: d.t, pause: node, ms };
    case 'leave':
      return { at: d.t, leave: node, rejoinAfterMs: ms };
    case 'cut':
      return { at: d.t, cut: node, ms };
    case 'drift': {
      const size = draw(d.random, [1_000, 20_000]);
      return { at: d.t, drift: node, ppm: d.random() < 0.5 ? -size : size, ms };
    }
  }
}

function drawJoin(d: Drawing): JoinFault | undefined {
  const spare = [...d.hosts].find(([, s]) => !s.joined);
  if (spare === undefined) return undefined;
  spare[1].joined = true;
  return { at: d.t, join: spare[0] };
}

function drawPartition(d: Drawing): PartitionFault | undefined {
  const nodes = reach(d);
  const a = d.random() < 0.5 ? [pick(d.random, nodes)] : nodes.filter(() => d.random() < 0.5);
  const b = nodes.filter((n) => !a.includes(n));
  if (a.length === 0 || b.length === 0) return undefined;
  const oneWay = d.random() < 0.25;
  return {
    at: d.t,
    partition: [a, b],
    ...(oneWay ? { oneWay: true as const } : {}),
    ms: d.lasting(),
  };
}

function drawReset(d: Drawing): ResetFault | undefined {
  const nodes = reach(d);
  const a = pick(d.random, nodes);
  const others = nodes.filter((n) => n !== a);
  if (others.length === 0) return undefined;
  return { at: d.t, reset: [a, pick(d.random, others)] };
}

// A fault on a node's links, or, half the time when there's another node, on its link to a peer.
function drawLinkFault(d: Drawing, kind: 'delay' | 'reorder' | 'lose' | 'duplicate'): Fault {
  const nodes = reach(d);
  const node = pick(d.random, nodes);
  const others = nodes.filter((n) => n !== node);
  const peer = others.length > 0 && d.random() < 0.5 ? { peer: pick(d.random, others) } : {};
  switch (kind) {
    case 'delay': {
      const lo = draw(d.random, [10, 100]);
      const latencyMs: [number, number] = [lo, lo + draw(d.random, [0, 400])];
      return { at: d.t, delay: node, ...peer, latencyMs, ms: d.lasting() };
    }
    case 'reorder': {
      const windowMs = draw(d.random, [5, 100]);
      const within = d.world.mode === 'chaos' && d.random() < 0.5;
      return {
        at: d.t,
        reorder: node,
        ...peer,
        windowMs,
        ...(within ? { within: true as const } : {}),
        ms: d.lasting(),
      };
    }
    case 'lose':
      return { at: d.t, lose: node, ...peer, rate: rateIn(d.random, 0.05, 0.5), ms: d.lasting() };
    case 'duplicate':
      return {
        at: d.t,
        duplicate: node,
        ...peer,
        rate: rateIn(d.random, 0.05, 0.5),
        ms: d.lasting(),
      };
  }
}

// A fault at the database, for every node, or half the time for one.
function drawDiskFault(d: Drawing, kind: 'slow' | 'hang' | 'error' | 'lostReplies'): DiskFault {
  const node = d.random() < 0.5 ? { node: pick(d.random, reach(d)) } : {};
  switch (kind) {
    case 'slow': {
      const lo = draw(d.random, [50, 500]);
      const latencyMs: [number, number] = [lo, lo + draw(d.random, [0, 2_000])];
      return { at: d.t, disk: 'slow', ...node, latencyMs, ms: d.lasting() };
    }
    case 'hang':
      return { at: d.t, disk: 'hang', ...node, ms: d.lasting() };
    case 'error':
      return { at: d.t, disk: 'error', ...node, rate: rateIn(d.random, 0.1, 1), ms: d.lasting() };
    case 'lostReplies':
      return {
        at: d.t,
        disk: 'lostReplies',
        ...node,
        rate: rateIn(d.random, 0.05, 0.5),
        ms: d.lasting(),
      };
  }
}

// A chance in [lo, hi], to two decimal places, so plans print short.
function rateIn(random: () => number, lo: number, hi: number): number {
  return Math.max(0.01, Math.round((lo + random() * (hi - lo)) * 100) / 100);
}
