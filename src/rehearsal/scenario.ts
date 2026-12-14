// A scenario and its runs (milestone 5, T5). A scenario is a value: nodes, a setup that each node
// incarnation runs, a workload each client runs, which faults to draw, and which invariants to
// check. A run is a seed and a plan (decision 0034): the seed draws a plan unless one is given,
// and every stream the run draws from, so a run is a pure function of the two.
//
// A run builds one simulation: a simulation clock, a clock per node incarnation, the simulated
// network and database, and the run loop (0033). It builds the scenario's world, if it has one,
// before any node (0057), carries out the plan, drives the workload on simulation time, records
// the history, and checks the invariants against it.
//
// A node's process ends when a fault kills it, or when it has left the cluster, gracefully or
// because it was downed, as a real process exits then. A process manager starts it again, as a
// new incarnation: after the fault's time for a kill or a leave, and otherwise after
// `restartAfterMs`. What's left of an ended process in this one is paused for good, so none of
// its timers or tasks run again, as none of a dead process's do.

import { checkId, checkInt, checkKeys, describe } from '../checks.js';
import { joinCluster, type Cluster } from '../cluster/membership.js';
import type { ShardStore } from '../cluster/shard-store.js';
import type { Transport } from '../cluster/transport.js';
import { checkLeases, type EntityType, type LeaseOptions } from '../cluster/sharding.js';
import { inspectSystem, plant, type Plant } from '../internal.js';
import { jsonCopy, type JsonValue } from '../json.js';
import { safeLogger, silentLogger, type Logger } from '../logger.js';
import type { Persistence } from '../persistence/types.js';
import { createSystem, type SystemHandle } from '../system.js';
import { ManualScheduler } from '../testkit/manual-scheduler.js';
import type { Scheduler } from '../scheduler.js';
import type { ActorRef, ActorSystem, SystemEvent } from '../types.js';
import { NodeClock, throughClock } from './clock.js';
import { simulatedDatabase, type DatabaseClient, type SimulatedDatabase } from './database.js';
import {
  entityOf,
  toJson,
  type EventEntry,
  type History,
  type HistoryEntry,
  type StartEntry,
} from './history.js';
import { checkInvariants, type Invariant, type Violation } from './invariants.js';
import { RunLoop } from './loop.js';
import { simulatedNetwork, type NetworkMode, type SimulatedNetwork } from './network.js';
import {
  checkFaults,
  checkPlan,
  drawPlan,
  endOf,
  type CheckedFaults,
  type CutFault,
  type DelayFault,
  type DiskFault,
  type DriftFault,
  type DuplicateFault,
  type Fault,
  type FaultOptions,
  type FaultPlan,
  type JoinFault,
  type JumpFault,
  type KillFault,
  type LeaveFault,
  type LoseFault,
  type OwnFault,
  type PartitionFault,
  type PauseFault,
  type PlanWorld,
  type ReorderFault,
  type ResetFault,
  type WorldFault,
} from './plan.js';
import { grantsHeldLeases } from './plants.js';
import { checkRange, draw, type Range } from './ranges.js';
import { decodeReplay, encodeReplay } from './replay.js';
import { chanceOf, stream, type Chance } from './streams.js';

export type { Chance } from './streams.js';

/** An entity an operation is on: its type and id, wherever it lives. */
export interface EntityHandle<M> {
  /** The entity type's name, as `sharding.init` registered it. */
  readonly type: string;
  /** The entity's id. */
  readonly id: string;
  /** Never set: it only carries the entity's message type. */
  readonly messages?: M;
}

/** What a scenario's `workload` gets, each time a client runs it. */
export interface WorkloadContext {
  /** The client running it. */
  readonly client: string;
  /** Simulation time, in ms. */
  readonly now: number;
  /** The client's workload stream. Draw only from this, so the workload repeats from the seed. */
  readonly chance: Chance;
  /** The entity of type `type` with this id. */
  readonly entity: <M>(type: string, id: string) => EntityHandle<M>;
  /**
   * Starts an operation called `name` on `entity`, which the history records: when it began,
   * every message `run` sends through the ref it's given, and how it ended. `run`'s promise
   * resolving is `ok`, with its value as the reply. Rejecting with an ask's timeout is `unknown`,
   * since the operation may or may not have happened, and with anything else, `failed`.
   */
  readonly op: <M, R>(
    name: string,
    entity: EntityHandle<M>,
    run: (ref: ActorRef<M>) => Promise<R>,
  ) => void;
}

/**
 * What a scenario's `world` gets, once per run, before any node starts (decision 0057).
 */
export interface WorldContext {
  /**
   * Simulation time, as a `Scheduler`: `now()`, `runSoon` and `setTimer`. It never drifts or
   * pauses, and no fault stops it, so what the world runs on it steps on through every fault to
   * the nodes. Its timers stop with the run, at its end.
   */
  readonly scheduler: Scheduler;
  /**
   * The world's own stream, drawn from the run's seed. Draw only from this, or from `chance.next`
   * handed on, so the world repeats from the seed. No other stream's draws ever shift it.
   */
  readonly chance: Chance;
  /**
   * Adds an entry of the scenario's own to the history, a `worldNote`, at this moment of
   * simulation time, tied to no node, for its invariants to read.
   * @param name What it records, such as `signalAspect`. A non-empty string.
   * @param data What it says, a JSON value, copied as it's passed in.
   * @throws TypeError for a name that isn't a non-empty string, or data that isn't JSON.
   */
  readonly note: (name: string, data?: JsonValue) => void;
  /** The scenario's own faults that land on the world, declared with `world: true`. */
  readonly faults: WorldFaults;
}

/** The world's view of the scenario's own faults that land on it (decision 0057). */
export interface WorldFaults {
  /** The scenario's own faults under way on the world now, in plan order. */
  readonly active: () => readonly WorldFault[];
  /**
   * Calls `listener` as each of the scenario's own faults on the world begins or ends, on
   * simulation time, just after the fault does. A listener that throws fails the run, as a timer
   * on the world's scheduler that throws does: the world is the scenario's own code, not the
   * system under test.
   * @returns A function that stops calling it.
   * @throws TypeError for a listener that isn't a function.
   */
  readonly on: (listener: (fault: WorldFault, phase: 'begin' | 'end') => void) => () => void;
}

/**
 * What a scenario's `setup` gets, on every incarnation of every node. `W` is what the scenario's
 * `world` returns, `undefined` without one.
 */
export interface SetupContext<W = undefined> {
  /** The node's name, which is its address. */
  readonly node: string;
  /** Which incarnation of the node this is, from 0. */
  readonly inc: number;
  /**
   * Whether the node is one of the scenario's clients: it runs the workload, it's no seed, and no
   * kill, pause, leave or drift lands on it. It hosts the entity types its setup registers with
   * `host: true`, as any node does, and `recovers` places each shard among the nodes that host
   * its type (decision 0057). Give `sharding.init` `host: !client` for a client that only routes.
   */
  readonly client: boolean;
  /**
   * The scenario's world, what its `world` returned: the same value on every incarnation of
   * every node, which outlives them all (decision 0057). Code on the node reaches it as a process
   * would reach the world outside it. Unhook what setup adds to it in {@link SetupContext.onEnd}.
   * `undefined` without a world.
   *
   * A listener setup adds to the world runs wherever the world calls it, on simulation time, even
   * while this node is paused. Wrap what should run as the node would, held while it's paused and
   * never once it has ended, in this context's `scheduler.runSoon`.
   */
  readonly world: W;
  /**
   * Calls `listener` once this incarnation has ended: killed, or exited after it left the
   * cluster or was downed (decision 0057). Unhook there what setup added to the world, such as a
   * listener on its clock, so a dead process never acts on it. Called at once if the incarnation
   * has ended already, and never for one still running when the run ends, since nothing runs
   * after that. A listener that throws is logged at `error` on the incarnation's logger, and the
   * others are still called.
   * @returns A function that stops it being called.
   * @throws TypeError for a listener that isn't a function.
   */
  readonly onEnd: (listener: () => void) => () => void;
  /** The incarnation's actor system, on its own clock. */
  readonly system: ActorSystem;
  /**
   * The incarnation's clock, the one its system's timers and `ctx.now()` run on, for code on the
   * node that reads time or waits outside an actor: a store's clock, a client that's slow to
   * answer (decision 0050). It drifts and pauses with the node, and its timers die with the
   * incarnation, as the process's would.
   */
  readonly scheduler: Scheduler;
  /** The node's place in the cluster. */
  readonly cluster: Cluster;
  /** The run's database, as this incarnation reaches it. */
  readonly db: { readonly persistence: () => Persistence };
  /** The scenario's own faults on this node (decision 0049). */
  readonly faults: NodeFaults;
  /**
   * Adds an entry of the scenario's own to the history, a `note`, at this moment of simulation
   * time, for its invariants to read (decision 0049). Dropped once this incarnation has ended.
   * @param name What it records, such as `modelCall`. A non-empty string.
   * @param data What it says, a JSON value, copied as it's passed in.
   * @throws TypeError for a name that isn't a non-empty string, or data that isn't JSON.
   */
  readonly note: (name: string, data?: JsonValue) => void;
}

/** A node's view of the scenario's own faults on it (decision 0049). */
export interface NodeFaults {
  /**
   * The scenario's own faults under way on this node now, in plan order. One that began before
   * this incarnation started, while the node was down, is under way too.
   */
  readonly active: () => readonly OwnFault[];
  /**
   * Calls `listener` as each of the scenario's own faults on this node begins or ends, on this
   * incarnation's clock: a paused node hears it once it wakes, and an ended one never does. A
   * listener that throws is logged at `error`, and the run carries on.
   * @returns A function that stops calling it.
   * @throws TypeError for a listener that isn't a function.
   */
  readonly on: (listener: (fault: OwnFault, phase: 'begin' | 'end') => void) => () => void;
}

/** The entity types a setup registered, so operations can find them by name. */
export type SetupResult = undefined | EntityType<never> | readonly EntityType<never>[];

/** The cluster each node joins: `joinCluster`'s timings and lease options. */
export interface ScenarioCluster {
  /** The cluster's name. Default `rehearsal`. */
  name?: string;
  /** As `joinCluster`'s: how often a node heartbeats and gossips. Default 1,000. */
  heartbeatMs?: number;
  /** As `joinCluster`'s: how long a member can go unheard. Default 5,000. */
  unreachableAfterMs?: number;
  /** As `joinCluster`'s: how long a member can stay unreachable. Default 10,000. */
  downAfterMs?: number;
  /** As `joinCluster`'s: how long the first seed tries the others. Default 5,000. */
  seedTimeoutMs?: number;
  /** As `joinCluster`'s: how each node times its shard leases. */
  leases?: LeaseOptions;
}

/**
 * Options for {@link scenario}. `W` is what `world` returns, which every `setup` gets: inferred
 * from `world`, and `undefined` without one.
 */
export interface ScenarioOptions<W = undefined> {
  /** The nodes that host shards and start at once. The first is the first seed. */
  nodes: readonly string[];
  /** Nodes that host shards but start only when a plan joins them. Default none. */
  spares?: readonly string[];
  /**
   * Nodes that run the workload. No kill, pause, leave or drift lands on them, and they're no
   * seeds, but partitions, resets and faults of the scenario's own can cut them off. They host
   * what their setup hosts (decision 0057). Default none.
   */
  clients?: readonly string[];
  /** How long a run lasts, in ms of simulation time. */
  durationMs: number;
  /**
   * How long the run ends with no fault, in ms, so the cluster can show it recovers. Default a
   * third of `durationMs`, and at most 20,000.
   */
  quietMs?: number;
  /** The cluster each node joins. */
  cluster?: ScenarioCluster;
  /**
   * Builds the scenario's world, once per run, before any node starts: what the system under test
   * acts on and must outlive every fault, such as a railway's trains and signals (decision 0057).
   * It runs on simulation time, from a stream of its own, and no fault but the scenario's own
   * that land on it reaches it. Every incarnation's setup gets what it returns as `world`.
   * Default none.
   * @example
   * ```ts
   * import { scenario } from '@kylewillett/troupe/rehearsal';
   *
   * const lamp = scenario({
   *   nodes: ['node-1', 'node-2'],
   *   durationMs: 30_000,
   *   faults: { nodes: true, own: { bulbOut: { world: true } } },
   *   // A lamp that blinks every second on simulation time, whatever happens to the nodes, and
   *   // stays dark while a bulbOut fault is under way.
   *   world: ({ scheduler, note, faults }) => {
   *     const watchers = new Set<(lit: boolean) => void>();
   *     let lit = false;
   *     const blink = (): void => {
   *       lit = !lit && faults.active().length === 0;
   *       note('lamp', { lit });
   *       for (const watch of watchers) watch(lit);
   *       scheduler.setTimer(blink, 1_000);
   *     };
   *     scheduler.setTimer(blink, 1_000);
   *     return { watchers };
   *   },
   *   setup: ({ world, scheduler, onEnd, note }) => {
   *     // Heard on the node's own clock: held while it's paused, and never once it has ended.
   *     const watch = (lit: boolean): void => {
   *       scheduler.runSoon(() => {
   *         note('sawLamp', { lit });
   *       });
   *     };
   *     world.watchers.add(watch);
   *     onEnd(() => world.watchers.delete(watch));
   *     return undefined;
   *   },
   * });
   * ```
   */
  world?: (ctx: WorldContext) => W;
  /** Registers the entity types on each node incarnation, and returns them. */
  setup: (ctx: SetupContext<W>) => SetupResult;
  /** Run by each client every `everyMs`, to start its operations. Default none. */
  workload?: (ctx: WorkloadContext) => void;
  /** The range each client's time between workload runs is drawn from, in ms. Default `[50, 250]`. */
  everyMs?: readonly [number, number];
  /** How far each incarnation's clock drifts at most, drawn as it starts, in ppm. Default 200. */
  driftPpm?: number;
  /** How long after a node exits on its own it starts again, in ms. Default 2,000. */
  restartAfterMs?: number;
  /** The simulated network's latency and reset timing. */
  network?: { latencyMs?: readonly [number, number]; resetAfterMs?: number };
  /** The simulated database's latency. */
  database?: { latencyMs?: readonly [number, number] };
  /** Which faults each seed's plan draws. Default none. */
  faults?: FaultOptions;
  /**
   * What each run is checked for, in this order. Default none. A failing seed is shrunk for the
   * first one in the list its run violated (`Failure.invariant`), so put the one you most want a
   * replay line for first.
   */
  invariants?: readonly Invariant[];
  /** How long an actor may be busy on one message before the run stalls. Default 30,000. */
  stallAfterMs?: number;
  /**
   * The version of the code under test, such as a library's own, when it isn't Troupe's. A
   * replay line records it beside Troupe's version, and {@link replay} names both when a line
   * from another one doesn't reproduce, since a fix to either can change what a seed's run does
   * (decision 0055). Default none.
   */
  version?: string;
}

/**
 * How to run a scenario once: a seed, with a plan in place of the one it draws and a time to cut
 * the run short at if you like, or a replay line, which holds all three.
 */
export type RunOptions =
  | {
      readonly seed: number;
      readonly plan?: FaultPlan;
      /**
       * Where to end the run, in ms of simulation time, if before `durationMs`. Everything up to
       * then happens as it would in the whole run. Shrinking cuts a failing run short this way.
       */
      readonly untilMs?: number;
    }
  | {
      /** A run's {@link Run.replay} line, which replays it exactly. */
      readonly replay: string;
    };

/** One run of a scenario: its seed and plan, what happened, and what broke. */
export interface Run {
  /** The run's seed. */
  readonly seed: number;
  /** The faults it carried out: the seed's plan, or the one it was given. */
  readonly plan: FaultPlan;
  /** Where the run ended, in ms of simulation time: `durationMs` unless it was cut short. */
  readonly untilMs: number;
  /** Everything it did, as JSON, the same byte for byte from the same seed and plan. */
  readonly history: History;
  /** What the invariants found. */
  readonly violations: readonly Violation[];
  /**
   * What the invariants found that's a stated limit rather than a bug, counted apart: the
   * violations an invariant marked {@link Violation.expected} (decision 0050), and overlaps
   * `oneLiveInstance` found in a run whose clocks went past the lease's margin, which decision
   * 0029 says it can't promise against, while the journal held: no acknowledged write lost and no
   * stale read.
   */
  readonly expected: readonly Violation[];
  /**
   * One line that replays this run exactly: its seed, plan and end, and its first violation,
   * which a replay checks it finds again. Pass it to `run({ replay })` or {@link replay}.
   */
  readonly replay: string;
}

/** A scenario, ready to run. */
export interface Scenario {
  /** The network mode its runs use, from `faults.network`. */
  readonly mode: NetworkMode;
  /** The version of the code under test, from its options, if they gave one (decision 0055). */
  readonly version?: string;
  /**
   * Runs it once: from `seed`, with `plan` in place of the one the seed draws, or from a replay
   * line.
   * @throws TypeError for a seed, plan, end or line that can't be run, before anything starts,
   * a line from a scenario in another network mode included.
   * @throws StallError if an actor waits on something outside the simulation.
   */
  run(opts: RunOptions): Promise<Run>;
  /** The plan `seed` draws. */
  plan(seed: number): FaultPlan;
}

/** What tests set that users can't: ways to plant a bug in what each node reaches. */
export interface ScenarioInternals {
  /** Wraps the shard store each node incarnation sees. */
  wrapStore?: (store: ShardStore, node: string) => ShardStore;
  /** Wraps the transport each node incarnation sees, under its clock. */
  wrapTransport?: (transport: Transport, node: string) => Transport;
  /** A bug to plant on every node incarnation (T6). */
  plant?: Plant;
  /**
   * Each node incarnation's logger, given its node, incarnation and the simulation's time, for
   * following a run while hunting (T7). Default silent.
   */
  logger?: (node: string, inc: number, now: () => number) => Logger;
}

const OPTIONS = new Set([
  'nodes',
  'spares',
  'clients',
  'durationMs',
  'quietMs',
  'cluster',
  'world',
  'setup',
  'workload',
  'everyMs',
  'driftPpm',
  'restartAfterMs',
  'network',
  'database',
  'faults',
  'invariants',
  'stallAfterMs',
  'version',
]);
const CLUSTER_OPTIONS = new Set([
  'name',
  'heartbeatMs',
  'unreachableAfterMs',
  'downAfterMs',
  'seedTimeoutMs',
  'leases',
]);
const RUN_OPTIONS = new Set(['seed', 'plan', 'untilMs']);
const REPLAY_OPTIONS = new Set(['replay']);

interface Checked {
  readonly nodes: readonly string[];
  readonly spares: readonly string[];
  readonly clients: readonly string[];
  readonly durationMs: number;
  readonly quietFrom: number;
  readonly cluster: Omit<ScenarioCluster, 'leases' | 'name'>;
  readonly clusterName: string;
  readonly leases: Required<LeaseOptions>;
  readonly world: ((ctx: WorldContext) => unknown) | undefined;
  readonly setup: (ctx: SetupContext<unknown>) => SetupResult;
  readonly workload: ((ctx: WorkloadContext) => void) | undefined;
  readonly every: Range;
  readonly driftPpm: number;
  readonly restartAfterMs: number;
  readonly network: { latencyMs?: readonly [number, number]; resetAfterMs?: number };
  readonly database: { latencyMs?: readonly [number, number] };
  readonly faults: CheckedFaults;
  readonly invariants: readonly Invariant[];
  readonly stallAfterMs: number | undefined;
  readonly version: string | undefined;
  readonly planWorld: PlanWorld;
}

/**
 * Makes a scenario: nodes, a world if it has one, a setup, a workload, faults and invariants,
 * checked here.
 * @throws TypeError for options that can't be used, unknown ones included, and for an invariant
 * that can't be checked in the scenario's network mode.
 */
export function scenario<W = undefined>(opts: ScenarioOptions<W>): Scenario {
  return scenarioWith(opts, {});
}

/** What rehearse needs to know of a scenario that its public face keeps to itself. */
export interface ScenarioInfo {
  readonly durationMs: number;
  /** When the quiet tail begins, which every fault must end by. */
  readonly quietFrom: number;
  readonly plant: Plant | undefined;
}

const infos = new WeakMap<Scenario, ScenarioInfo>();

/**
 * What rehearse needs to know of `s`.
 * @throws TypeError for a scenario `scenario()` didn't make.
 */
export function scenarioInfo(s: Scenario): ScenarioInfo {
  const info = infos.get(s);
  if (info === undefined) throw new TypeError('rehearse: not a scenario made by scenario()');
  return info;
}

/** {@link scenario}, with what only tests set. */
export function scenarioWith<W = undefined>(
  opts: ScenarioOptions<W>,
  internals: ScenarioInternals,
): Scenario {
  const checked = checkOptions(opts);
  const made: Scenario = {
    mode: checked.faults.mode,
    ...(checked.version === undefined ? {} : { version: checked.version }),
    plan: (seed) => {
      checkSeed(seed);
      return drawPlan(stream(seed, 'plan'), checked.planWorld, checked.faults);
    },
    run: async (ropts) => {
      const { seed, plan, untilMs } = runOptions(ropts, checked, internals);
      const sim = new Simulation(checked, internals, seed, plan, untilMs);
      const history = await sim.run();
      const { violations, expected } = checkInvariants(checked.invariants, history);
      const first = violations[0];
      const replay = encodeReplay({
        seed,
        mode: checked.faults.mode,
        plan,
        ...(untilMs < checked.durationMs ? { untilMs } : {}),
        ...(internals.plant === undefined ? {} : { plant: internals.plant }),
        ...(first === undefined
          ? {}
          : { violation: { invariant: first.invariant, message: first.message } }),
        ...(checked.version === undefined ? {} : { scenarioVersion: checked.version }),
      });
      return { seed, plan, untilMs, history, violations, expected, replay };
    },
  };
  infos.set(made, {
    durationMs: checked.durationMs,
    quietFrom: checked.quietFrom,
    plant: internals.plant,
  });
  return made;
}

/** A run's seed, checked plan and end, from its options or its replay line. */
function runOptions(
  ropts: RunOptions,
  checked: Checked,
  internals: ScenarioInternals,
): { seed: number; plan: FaultPlan; untilMs: number } {
  const raw: unknown = ropts;
  if (typeof raw === 'object' && raw !== null && 'replay' in raw) {
    checkKeys(raw, REPLAY_OPTIONS, 'run');
    const line = decodeReplay(raw.replay);
    if (line.mode !== checked.faults.mode) {
      throw new TypeError(
        `run: this line was recorded with the network in ${line.mode} mode, and this scenario's is in ${checked.faults.mode} mode`,
      );
    }
    if (line.plant !== internals.plant) {
      throw new TypeError(
        line.plant === undefined
          ? `run: this line was recorded with no bug planted, and this scenario has ${String(internals.plant)} planted`
          : `run: this line was recorded with the bug ${line.plant} planted, and this scenario doesn't plant it`,
      );
    }
    return runOptions(
      {
        seed: line.seed,
        plan: line.plan,
        ...(line.untilMs === undefined ? {} : { untilMs: line.untilMs }),
      },
      checked,
      internals,
    );
  }
  checkKeys(ropts, RUN_OPTIONS, 'run');
  // Not a replay line, which was handled above.
  const opts = ropts as Extract<RunOptions, { readonly seed: number }>;
  const { seed } = opts;
  checkSeed(seed);
  const untilMs = opts.untilMs ?? checked.durationMs;
  checkInt(untilMs, 'run: untilMs');
  if (untilMs > checked.durationMs) {
    throw new TypeError(
      `run: untilMs must be at most durationMs, ${String(checked.durationMs)}, got ${String(untilMs)}`,
    );
  }
  const plan =
    opts.plan === undefined
      ? drawPlan(stream(seed, 'plan'), checked.planWorld, checked.faults)
      : checkPlan(opts.plan, checked.planWorld);
  return { seed, plan, untilMs };
}

function checkSeed(seed: unknown): void {
  if (typeof seed !== 'number' || !Number.isSafeInteger(seed)) {
    throw new TypeError(`run: seed must be a safe integer, got ${describe(seed)}`);
  }
}

function checkNames(value: unknown, what: string, min: number): readonly string[] {
  if (value === undefined && min === 0) return [];
  if (!Array.isArray(value) || value.length < min) {
    throw new TypeError(
      `scenario: ${what} must be a list of node names${min > 0 ? ', not empty' : ''}, got ${describe(value)}`,
    );
  }
  for (const name of value as unknown[]) checkId(name, `scenario: ${what}`);
  return [...(value as string[])];
}

// Each group of options is checked in the order the options are listed, so options with two
// mistakes always name the same one first.
function checkOptions<W>(opts: ScenarioOptions<W>): Checked {
  checkKeys(opts, OPTIONS, 'scenario');
  const { nodes, spares, clients } = checkNodes(opts);
  const { durationMs, quietMs } = checkDuration(opts);
  const { clusterName, timings, leases } = checkCluster(opts.cluster ?? {});
  checkFunctions(opts);
  const load = checkLoad(opts);
  const faults = checkFaults(opts.faults, {
    hosts: [...nodes, ...spares],
    spares,
    clients,
    world: opts.world !== undefined,
  });
  const invariants = checkInvariantList(opts.invariants ?? [], faults.mode);
  if (opts.stallAfterMs !== undefined) checkInt(opts.stallAfterMs, 'scenario: stallAfterMs');
  if (opts.version !== undefined && (typeof opts.version !== 'string' || opts.version === '')) {
    throw new TypeError(
      `scenario: version must be a non-empty string, got ${describe(opts.version)}`,
    );
  }
  const quietFrom = durationMs - quietMs;
  return {
    nodes,
    spares,
    clients,
    durationMs,
    quietFrom,
    cluster: timings,
    clusterName,
    leases,
    world: opts.world,
    // Setup gets the world `world` returned, which is a W.
    setup: opts.setup as (ctx: SetupContext<unknown>) => SetupResult,
    workload: opts.workload,
    ...load,
    faults,
    invariants,
    stallAfterMs: opts.stallAfterMs,
    version: opts.version,
    planWorld: {
      hosts: [...nodes, ...spares],
      spares,
      clients,
      mode: faults.mode,
      quietFrom,
      maxJumpMs: Math.max(1, leases.marginMs),
      own: new Map(
        [...faults.own].filter(([, kind]) => !kind.world).map(([name, kind]) => [name, kind.nodes]),
      ),
      worldKinds: new Set([...faults.own].filter(([, kind]) => kind.world).map(([name]) => name)),
    },
  };
}

function checkNodes<W>(opts: ScenarioOptions<W>): Pick<Checked, 'nodes' | 'spares' | 'clients'> {
  const nodes = checkNames(opts.nodes, 'nodes', 1);
  const spares = checkNames(opts.spares, 'spares', 0);
  const clients = checkNames(opts.clients, 'clients', 0);
  const all = [...nodes, ...spares, ...clients];
  const twice = all.find((name, i) => all.indexOf(name) !== i);
  if (twice !== undefined) throw new TypeError(`scenario: ${twice} is named more than once`);
  return { nodes, spares, clients };
}

function checkDuration<W>(opts: ScenarioOptions<W>): { durationMs: number; quietMs: number } {
  checkInt(opts.durationMs, 'scenario: durationMs');
  const { durationMs } = opts;
  const quietMs = opts.quietMs ?? Math.min(20_000, Math.floor(durationMs / 3));
  checkInt(quietMs, 'scenario: quietMs', { min: 0 });
  if (quietMs > durationMs) {
    throw new TypeError(`scenario: quietMs must be at most durationMs, got ${String(quietMs)}`);
  }
  return { durationMs, quietMs };
}

function checkCluster(cluster: ScenarioCluster): {
  clusterName: string;
  timings: Checked['cluster'];
  leases: Required<LeaseOptions>;
} {
  checkKeys(cluster, CLUSTER_OPTIONS, 'scenario: cluster');
  const { name: clusterName = 'rehearsal', leases, ...timings } = cluster;
  return { clusterName, timings, leases: checkLeases(leases) };
}

function checkFunctions<W>(opts: ScenarioOptions<W>): void {
  const world: unknown = opts.world;
  if (world !== undefined && typeof world !== 'function') {
    throw new TypeError(`scenario: world must be a function, got ${describe(world)}`);
  }
  if (typeof opts.setup !== 'function') {
    throw new TypeError(`scenario: setup must be a function, got ${describe(opts.setup)}`);
  }
  const workload: unknown = opts.workload;
  if (workload !== undefined && typeof workload !== 'function') {
    throw new TypeError(`scenario: workload must be a function, got ${describe(workload)}`);
  }
}

// How often the workload starts operations, the nodes' clocks, restarts, and the latencies of the
// network and the database.
function checkLoad<W>(
  opts: ScenarioOptions<W>,
): Pick<Checked, 'every' | 'driftPpm' | 'restartAfterMs' | 'network' | 'database'> {
  const every = checkRange(opts.everyMs ?? [50, 250], 'scenario: everyMs');
  if (every[0] < 1) throw new TypeError('scenario: everyMs must start at 1 ms or more');
  const driftPpm = opts.driftPpm ?? 200;
  checkInt(driftPpm, 'scenario: driftPpm', { min: 0 });
  if (driftPpm > 100_000) {
    throw new TypeError(`scenario: driftPpm must be at most 100,000, got ${String(driftPpm)}`);
  }
  const restartAfterMs = opts.restartAfterMs ?? 2_000;
  checkInt(restartAfterMs, 'scenario: restartAfterMs');
  const network = opts.network ?? {};
  checkKeys(network, new Set(['latencyMs', 'resetAfterMs']), 'scenario: network');
  const database = opts.database ?? {};
  checkKeys(database, new Set(['latencyMs']), 'scenario: database');
  return { every, driftPpm, restartAfterMs, network, database };
}

function checkInvariantList(invariants: unknown, mode: NetworkMode): readonly Invariant[] {
  if (!Array.isArray(invariants)) {
    throw new TypeError(`scenario: invariants must be a list, got ${describe(invariants)}`);
  }
  for (const inv of invariants as unknown[]) {
    const i = inv as Partial<Invariant> | null;
    if (typeof i?.name !== 'string' || typeof i.check !== 'function') {
      throw new TypeError('scenario: each invariant must have a name and a check function');
    }
    if (i.modes !== undefined && !i.modes.includes(mode)) {
      throw new TypeError(
        `scenario: ${i.name} can't be checked with the network in ${mode} mode, which ` +
          'breaks the Transport contract it rests on (decision 0035)',
      );
    }
  }
  return invariants as Invariant[];
}

// The faults the network carries out.
type NetworkFault =
  PartitionFault | ResetFault | DelayFault | ReorderFault | LoseFault | DuplicateFault;

/** One incarnation of a node. */
interface Incarnation {
  readonly node: string;
  readonly inc: number;
  /** `<address>#<uid>`, how refs from it read in the history. */
  readonly self: string;
  readonly driftPpm: number;
  readonly clock: NodeClock;
  readonly handle: SystemHandle;
  readonly cluster: Cluster;
  readonly client: DatabaseClient;
  readonly types: Map<string, EntityType<never>>;
  readonly logger: Logger;
  /** Who hears the scenario's own faults on this incarnation's node. */
  readonly listeners: Set<(fault: OwnFault, phase: 'begin' | 'end') => void>;
  /** Who's told once it has ended (decision 0057). */
  readonly endListeners: Set<() => void>;
  ended: boolean;
}

/** A node's name, and whichever incarnation of it is running. */
interface Slot {
  readonly name: string;
  readonly client: boolean;
  current: Incarnation | undefined;
  incarnations: number;
  // When a process manager starts it next, and how to call that off.
  cancelRestart: (() => void) | undefined;
}

/** One run: everything it simulates, the scenario's world among it, and the history it records. */
class Simulation {
  readonly #o: Checked;
  readonly #internals: ScenarioInternals;
  readonly #seed: number;
  readonly #plan: FaultPlan;
  readonly #untilMs: number;
  readonly #sim = new ManualScheduler({ maxSteps: 10_000_000 });
  readonly #loop: RunLoop;
  readonly #network: SimulatedNetwork;
  readonly #db: SimulatedDatabase;
  readonly #slots = new Map<string, Slot>();
  readonly #history: HistoryEntry[] = [];
  // The scenario's own faults under way, by their place in the plan.
  readonly #own = new Map<number, OwnFault>();
  // Those under way on the scenario's world, and who on it hears them (decision 0057).
  readonly #worldFaults = new Map<number, WorldFault>();
  readonly #worldListeners = new Set<(fault: WorldFault, phase: 'begin' | 'end') => void>();
  // What the scenario's `world` returned, which every setup gets.
  #world: unknown = undefined;
  #ops = 0;

  constructor(
    o: Checked,
    internals: ScenarioInternals,
    seed: number,
    plan: FaultPlan,
    untilMs: number,
  ) {
    this.#o = o;
    this.#internals = internals;
    this.#seed = seed;
    this.#plan = plan;
    this.#untilMs = untilMs;
    this.#loop = new RunLoop(
      this.#sim,
      o.stallAfterMs === undefined ? {} : { stallAfterMs: o.stallAfterMs },
    );
    this.#network = simulatedNetwork({
      ...o.network,
      scheduler: this.#sim,
      random: stream(seed, 'network'),
      mode: o.faults.mode,
    });
    this.#db = simulatedDatabase({
      ...o.database,
      scheduler: this.#sim,
      random: stream(seed, 'database'),
      observe: (call) => {
        if (!RECORDED_CALLS.has(call.op)) return;
        this.#history.push({ kind: 'db', time: this.#sim.now(), ...call });
      },
    });
    for (const name of [...o.nodes, ...o.spares]) this.#slot(name, false);
    for (const name of o.clients) this.#slot(name, true);
  }

  async run(): Promise<History> {
    const o = this.#o;
    this.#history.push({
      kind: 'run',
      time: 0,
      seed: this.#seed,
      mode: o.faults.mode,
      nodes: o.nodes,
      spares: o.spares,
      clients: o.clients,
      durationMs: o.durationMs,
      quietFrom: o.quietFrom,
      leases: { ttlMs: o.leases.ttlMs, renewMs: o.leases.renewMs, marginMs: o.leases.marginMs },
      plan: this.#plan,
      ...(this.#untilMs < o.durationMs ? { untilMs: this.#untilMs } : {}),
    });
    if (o.world !== undefined) this.#world = o.world(this.#worldContext());
    for (const name of [...o.nodes, ...o.clients]) this.#start(name);
    for (const [index, fault] of this.#plan.entries()) {
      this.#sim.setTimer(() => {
        this.#begin(index, fault);
      }, fault.at);
    }
    if (o.workload !== undefined) {
      for (const client of o.clients) this.#drive(client, o.workload);
    }
    await this.#loop.runUntil(this.#untilMs);
    this.#history.push({
      kind: 'journal',
      time: this.#sim.now(),
      events: this.#db.events().map((e) => ({
        persistenceId: e.persistenceId,
        seq: e.seq,
        event: toJson(e.event, ''),
      })),
    });
    return this.#history;
  }

  #slot(name: string, client: boolean): void {
    this.#slots.set(name, {
      name,
      client,
      current: undefined,
      incarnations: 0,
      cancelRestart: undefined,
    });
  }

  #get(name: string): Slot {
    const slot = this.#slots.get(name);
    // Plans are checked against the scenario's names, so every name has a slot.
    if (slot === undefined) throw new Error(`no node ${name}`);
    return slot;
  }

  // Starts a new incarnation of a node that isn't running.
  #start(name: string): void {
    const slot = this.#get(name);
    if (slot.current !== undefined) return;
    slot.cancelRestart?.();
    slot.cancelRestart = undefined;
    const inc = slot.incarnations++;
    const o = this.#o;
    const driftPpm = Math.round(
      (stream(this.#seed, `clock ${name} ${String(inc)}`)() * 2 - 1) * o.driftPpm,
    );
    const clock = new NodeClock(this.#sim, { driftPpm });
    const logger = this.#internals.logger?.(name, inc, () => this.#sim.now()) ?? silentLogger;
    const handle = createSystem({
      name: 'node',
      scheduler: clock,
      random: stream(this.#seed, `node ${name} ${String(inc)}`),
      logger,
    });
    const bug = this.#internals.plant;
    if (bug !== undefined) plant(handle.system, bug);
    const raw = this.#network.transport(name);
    const wrapped =
      this.#internals.wrapTransport === undefined ? raw : this.#internals.wrapTransport(raw, name);
    const transport = throughClock(wrapped, clock);
    const client = this.#db.connect(name, clock);
    const own =
      this.#internals.wrapStore === undefined
        ? client.shards
        : this.#internals.wrapStore(client.shards, name);
    const shards = bug === 'grants-held' ? grantsHeldLeases(own) : own;
    const cluster = joinCluster(handle.system, {
      ...o.cluster,
      name: o.clusterName,
      transport,
      seeds: o.nodes,
      shards,
      leases: o.leases,
    });
    const self = `${name}#${String(cluster.self.uid)}`;
    const incarnation: Incarnation = {
      node: name,
      inc,
      self,
      driftPpm,
      clock,
      handle,
      cluster,
      client,
      types: new Map(),
      logger: safeLogger(logger),
      listeners: new Set(),
      endListeners: new Set(),
      ended: false,
    };
    slot.current = incarnation;
    this.#loop.watch(handle, clock, name);
    // What it hosts is known only once its setup has run, below.
    const started: { -readonly [K in keyof StartEntry]: StartEntry[K] } = {
      kind: 'start',
      time: this.#sim.now(),
      node: name,
      inc,
      uid: cluster.self.uid,
      driftPpm,
    };
    this.#history.push(started);
    handle.system.events.subscribe(
      (event) => {
        this.#record(incarnation, event);
      },
      { messages: true },
    );
    // A node that never got in, or was downed, exits, and its process manager starts it again.
    cluster.whenUp.catch(() => {
      this.#exit(incarnation);
    });
    const result = o.setup({
      node: name,
      inc,
      client: slot.client,
      system: handle.system,
      scheduler: frozenScheduler(clock),
      cluster,
      db: { persistence: () => client.persistence },
      faults: this.#nodeFaults(incarnation),
      note: (noteName, data) => {
        this.#note(incarnation, noteName, data);
      },
      world: this.#world,
      onEnd: (listener) => this.#onEnd(incarnation, listener),
    });
    const types: readonly EntityType<never>[] =
      result === undefined ? [] : Array.isArray(result) ? result : [result as EntityType<never>];
    for (const type of types) incarnation.types.set(type.type, type);
    started.hosts = (inspectSystem(handle.system).cluster()?.entityTypes() ?? [])
      .filter((t) => t.host)
      .map((t) => t.type);
  }

  // What the scenario's world gets: simulation time, its own stream, notes and its own faults.
  #worldContext(): WorldContext {
    return {
      scheduler: frozenScheduler(this.#sim),
      chance: chanceOf(stream(this.#seed, 'world')),
      note: (name, data) => {
        const note = noteOf(name, data);
        this.#history.push({ kind: 'worldNote', time: this.#sim.now(), ...note });
      },
      faults: {
        active: () => [...this.#worldFaults].sort(([a], [b]) => a - b).map(([, f]) => f),
        on: (listener) => {
          if (typeof listener !== 'function') {
            throw new TypeError(
              `world faults.on: listener must be a function, got ${describe(listener)}`,
            );
          }
          // Wrapped, so the same function added twice is called twice and removed once each.
          const own = (fault: WorldFault, phase: 'begin' | 'end'): void => {
            listener(fault, phase);
          };
          this.#worldListeners.add(own);
          return () => {
            this.#worldListeners.delete(own);
          };
        },
      },
    };
  }

  #onEnd(incarnation: Incarnation, listener: () => void): () => void {
    if (typeof listener !== 'function') {
      throw new TypeError(`onEnd: listener must be a function, got ${describe(listener)}`);
    }
    if (incarnation.ended) {
      this.#callEndListener(incarnation, listener);
      return () => undefined;
    }
    const own = (): void => {
      listener();
    };
    incarnation.endListeners.add(own);
    return () => {
      incarnation.endListeners.delete(own);
    };
  }

  #callEndListener(incarnation: Incarnation, listener: () => void): void {
    try {
      listener();
    } catch (error) {
      incarnation.logger.error('an onEnd listener threw', {
        node: incarnation.node,
        inc: incarnation.inc,
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      });
    }
  }

  #nodeFaults(incarnation: Incarnation): NodeFaults {
    return {
      active: () =>
        [...this.#own]
          .filter(([, f]) => f.node === incarnation.node)
          .sort(([a], [b]) => a - b)
          .map(([, f]) => f),
      on: (listener) => {
        if (typeof listener !== 'function') {
          throw new TypeError(`faults.on: listener must be a function, got ${describe(listener)}`);
        }
        incarnation.listeners.add(listener);
        return () => {
          incarnation.listeners.delete(listener);
        };
      },
    };
  }

  #note(incarnation: Incarnation, name: unknown, data: unknown): void {
    const note = noteOf(name, data);
    if (incarnation.ended) return;
    this.#history.push({
      kind: 'note',
      time: this.#sim.now(),
      node: incarnation.node,
      inc: incarnation.inc,
      ...note,
    });
  }

  // One of the scenario's own faults: under way until it ends, and told to its node's listeners.
  #applyOwn(index: number, fault: OwnFault): () => void {
    this.#own.set(index, fault);
    this.#tell(fault, 'begin');
    return () => {
      this.#own.delete(index);
      this.#tell(fault, 'end');
    };
  }

  // One of the scenario's own faults on its world: under way until it ends, and told to the
  // world's listeners on simulation time, which nothing pauses (decision 0057).
  #applyWorld(index: number, fault: WorldFault): () => void {
    this.#worldFaults.set(index, fault);
    this.#tellWorld(fault, 'begin');
    return () => {
      this.#worldFaults.delete(index);
      this.#tellWorld(fault, 'end');
    };
  }

  #tellWorld(fault: WorldFault, phase: 'begin' | 'end'): void {
    for (const listener of this.#worldListeners) {
      this.#sim.runSoon(() => {
        if (this.#worldListeners.has(listener)) listener(fault, phase);
      });
    }
  }

  // Tells the running incarnation of the fault's node, on its own clock.
  #tell(fault: OwnFault, phase: 'begin' | 'end'): void {
    const incarnation = this.#get(fault.node).current;
    if (incarnation === undefined) return;
    for (const listener of incarnation.listeners) {
      incarnation.clock.runSoon(() => {
        if (incarnation.ended || !incarnation.listeners.has(listener)) return;
        try {
          listener(fault, phase);
        } catch (error) {
          incarnation.logger.error("a listener for the scenario's own faults threw", {
            own: fault.own,
            phase,
            error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          });
        }
      });
    }
  }

  #record(incarnation: Incarnation, event: SystemEvent): void {
    if (incarnation.ended) return;
    if (event.type === 'processed') return;
    if (event.type === 'delivered' && entityOf(event.path) === undefined) return;
    const entry: EventEntry = {
      kind: 'event',
      time: this.#sim.now(),
      node: incarnation.node,
      inc: incarnation.inc,
      event: toJson(event, incarnation.self) as EventEntry['event'],
    };
    this.#history.push(entry);
    if (
      event.type === 'memberDown' &&
      event.address === incarnation.node &&
      `${event.address}#${String(event.uid)}` === incarnation.self
    ) {
      // Downed, it has left the cluster: it can only come back as a new incarnation.
      this.#exit(incarnation);
    }
  }

  // Ends an incarnation's process. Paused for good, nothing of it runs again.
  #end(incarnation: Incarnation, why: 'killed' | 'exited'): void {
    if (incarnation.ended) return;
    incarnation.ended = true;
    const slot = this.#get(incarnation.node);
    if (slot.current === incarnation) slot.current = undefined;
    incarnation.clock.pause();
    this.#loop.unwatch(incarnation.handle);
    this.#network.kill(incarnation.node);
    incarnation.client.close();
    this.#history.push({
      kind: 'stop',
      time: this.#sim.now(),
      node: incarnation.node,
      inc: incarnation.inc,
      why,
    });
    const listeners = [...incarnation.endListeners];
    incarnation.endListeners.clear();
    for (const listener of listeners) this.#callEndListener(incarnation, listener);
  }

  // A process that exits on its own is started again after restartAfterMs.
  #exit(incarnation: Incarnation): void {
    if (incarnation.ended) return;
    this.#end(incarnation, 'exited');
    this.#restartIn(incarnation.node, this.#o.restartAfterMs);
  }

  #restartIn(name: string, ms: number): void {
    const slot = this.#get(name);
    slot.cancelRestart?.();
    slot.cancelRestart = this.#sim.setTimer(() => {
      slot.cancelRestart = undefined;
      this.#start(name);
    }, ms);
  }

  #begin(index: number, fault: Fault): void {
    this.#history.push({ kind: 'fault', time: this.#sim.now(), index, phase: 'begin', fault });
    if ('leave' in fault) {
      this.#leave(fault, index);
      return;
    }
    const end =
      'own' in fault
        ? this.#applyOwn(index, fault)
        : 'world' in fault
          ? this.#applyWorld(index, fault)
          : this.#apply(fault);
    this.#sim.setTimer(
      () => {
        end?.();
        this.#history.push({ kind: 'fault', time: this.#sim.now(), index, phase: 'end', fault });
      },
      endOf(fault) - fault.at,
    );
  }

  // Carries a fault out, and returns what ends it. Leaves have their own path.
  #apply(fault: Exclude<Fault, LeaveFault | OwnFault | WorldFault>): (() => void) | undefined {
    if ('kill' in fault || 'pause' in fault || 'join' in fault || 'drift' in fault) {
      return this.#applyToNode(fault);
    }
    if ('cut' in fault || 'jump' in fault || 'disk' in fault) return this.#applyToDatabase(fault);
    return this.#applyToNetwork(fault);
  }

  #applyToNode(fault: KillFault | PauseFault | JoinFault | DriftFault): (() => void) | undefined {
    if ('kill' in fault) {
      const current = this.#get(fault.kill).current;
      if (current !== undefined) this.#end(current, 'killed');
      return () => {
        this.#start(fault.kill);
      };
    }
    if ('join' in fault) {
      this.#start(fault.join);
      return undefined;
    }
    if ('pause' in fault) {
      const current = this.#get(fault.pause).current;
      if (current === undefined || current.clock.paused) return undefined;
      current.clock.pause();
      return () => {
        if (!current.ended) current.clock.resume();
      };
    }
    const current = this.#get(fault.drift).current;
    if (current === undefined) return undefined;
    current.clock.setDrift(fault.ppm);
    return () => {
      if (!current.ended) current.clock.setDrift(current.driftPpm);
    };
  }

  #applyToNetwork(fault: NetworkFault): (() => void) | undefined {
    const net = this.#network;
    const link = (node: string, peer: string | undefined): { node: string; peer?: string } =>
      peer === undefined ? { node } : { node, peer };
    if ('partition' in fault) {
      const [a, b] = fault.partition;
      return net.partition(a, b, fault.oneWay === true ? { oneWay: true } : {});
    }
    if ('reset' in fault) {
      net.reset(fault.reset[0], fault.reset[1]);
      return undefined;
    }
    if ('delay' in fault)
      return net.delay({ ...link(fault.delay, fault.peer), latencyMs: fault.latencyMs });
    if ('reorder' in fault) {
      return net.reorder({
        ...link(fault.reorder, fault.peer),
        windowMs: fault.windowMs,
        ...(fault.within === true ? { within: true } : {}),
      });
    }
    if ('lose' in fault) return net.lose({ ...link(fault.lose, fault.peer), rate: fault.rate });
    return net.duplicate({ ...link(fault.duplicate, fault.peer), rate: fault.rate });
  }

  #applyToDatabase(fault: CutFault | JumpFault | DiskFault): (() => void) | undefined {
    const db = this.#db;
    if ('cut' in fault) return db.cutOff(fault.cut);
    if ('jump' in fault) {
      db.jump(fault.jump);
      return undefined;
    }
    const node = fault.node === undefined ? {} : { node: fault.node };
    switch (fault.disk) {
      case 'slow':
        return db.slow({ ...node, latencyMs: fault.latencyMs });
      case 'hang':
        return db.hang(node);
      case 'error':
        return db.fail({ ...node, rate: fault.rate });
      default:
        return db.loseReplies({ ...node, rate: fault.rate });
    }
  }

  // A graceful leave: the node hands its shards off and exits, then starts again once
  // rejoinAfterMs has passed since it began to leave, or as soon as it has left if that's later.
  #leave(fault: LeaveFault, index: number): void {
    const slot = this.#get(fault.leave);
    const current = slot.current;
    const rejoinAt = fault.at + fault.rejoinAfterMs;
    const rejoin = (): void => {
      this.#start(fault.leave);
      this.#history.push({ kind: 'fault', time: this.#sim.now(), index, phase: 'end', fault });
    };
    if (current === undefined) {
      this.#sim.setTimer(rejoin, rejoinAt - this.#sim.now());
      return;
    }
    const left = (): void => {
      if (current.ended) return;
      this.#end(current, 'exited');
      slot.cancelRestart?.();
      slot.cancelRestart = this.#sim.setTimer(
        () => {
          slot.cancelRestart = undefined;
          rejoin();
        },
        Math.max(0, rejoinAt - this.#sim.now()),
      );
    };
    current.cluster.leave().then(left, left);
  }

  // Runs a client's workload every so often, on simulation time, from the client's own stream.
  #drive(client: string, workload: (ctx: WorkloadContext) => void): void {
    const random = stream(this.#seed, `workload ${client}`);
    const chance: Chance = chanceOf(random);
    const tick = (): void => {
      workload({
        client,
        now: this.#sim.now(),
        chance,
        entity: (type, id) => ({ type, id }),
        op: (name, entity, run) => {
          this.#op(client, name, entity, run);
        },
      });
      this.#sim.setTimer(tick, draw(random, this.#o.every));
    };
    this.#sim.setTimer(tick, draw(random, this.#o.every));
  }

  #op<M, R>(
    client: string,
    name: string,
    entity: EntityHandle<M>,
    run: (ref: ActorRef<M>) => Promise<R>,
  ): void {
    const op = this.#ops++;
    const time = (): number => this.#sim.now();
    this.#history.push({
      kind: 'invoke',
      time: time(),
      op,
      client,
      name,
      entity: { type: entity.type, id: entity.id },
    });
    const fail = (error: unknown): void => {
      this.#history.push({
        kind: 'complete',
        time: time(),
        op,
        outcome: isTimeout(error) ? 'unknown' : 'failed',
        error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
      });
    };
    const current = this.#get(client).current;
    const type = current?.types.get(entity.type);
    if (current === undefined || type === undefined) {
      fail(
        new Error(current === undefined ? `${client} is down` : `no entity type ${entity.type}`),
      );
      return;
    }
    const inner = type.ref(entity.id) as unknown as ActorRef<M>;
    const sent = (message: M): void => {
      this.#history.push({
        kind: 'send',
        time: time(),
        op,
        client,
        message: toJson(message, current.self),
      });
    };
    const ref: ActorRef<M> = {
      path: inner.path,
      tell: (message) => {
        sent(message);
        inner.tell(message);
      },
      ask: (build, aopts) =>
        inner.ask((replyTo) => {
          const message = build(replyTo);
          sent(message);
          return message;
        }, aopts),
    };
    let promise: Promise<R>;
    try {
      promise = run(ref);
    } catch (error) {
      fail(error);
      return;
    }
    Promise.resolve(promise).then((reply) => {
      this.#history.push({
        kind: 'complete',
        time: time(),
        op,
        outcome: 'ok',
        reply: toJson(reply, current.self),
      });
    }, fail);
  }
}

/** The database calls a history records: appends and lease changes, not reads. */
const RECORDED_CALLS = new Set(['journal.append', 'shards.acquire', 'shards.release']);

function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === 'AskTimeoutError';
}

/** A note's name and data, checked, with the data copied (decisions 0049 and 0057). */
function noteOf(name: unknown, data: unknown): { name: string; data?: JsonValue } {
  checkId(name, 'note: name');
  if (data === undefined) return { name: name as string };
  const copied = jsonCopy(data, {});
  if (!copied.ok) throw new TypeError(`note: data must be a JSON value: ${copied.problem}`);
  return { name: name as string, data: copied.value };
}

/**
 * A clock as setup or the world sees it: reading time and setting timers, never pausing it or
 * changing its rate, which only the plan does (decision 0050).
 */
function frozenScheduler(clock: Scheduler): Scheduler {
  return Object.freeze({
    now: () => clock.now(),
    runSoon: (task: () => void) => {
      clock.runSoon(task);
    },
    setTimer: (task: () => void, delayMs: number) => clock.setTimer(task, delayMs),
  });
}
