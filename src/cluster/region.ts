// An entity type's region, at /system/sharding/<type> on every node that initialises the type
// (decision 0030). Regions route: a message for an entity goes to its shard here if this node
// holds the shard's lease, to the holder's region if another node does, and otherwise waits here,
// in order, while the region finds the shard a home. Regions talk to each other with ordinary
// remote messages, so the routing is visible as everything else is.
//
// Finding a home always starts from the store, which is the only thing that says who holds a
// lease. If nobody does, the shard's desired owner by rendezvous hashing acquires it: this region,
// or the one it asks with `start`. A region that gets a message for a shard it doesn't hold sends
// it back with `notOwner`, and the sender looks again. Every wait and retry is on the scheduler,
// with jitter from the system's random (decision 0003).
//
// A region leaving gracefully says farewell before it stops (decision 0052): once its shards have
// gone, it tells each peer it has left, and sends back whatever still reaches it until every peer
// has answered. Remoting keeps order per pair of nodes, so a peer's answer arrives after anything
// it sent before hearing, and nothing sent to the leaving node is lost when it stops.
import { actor } from '../actor.js';
import { internalsOf, type Plant } from '../internal.js';
import { supervise } from '../supervision.js';
import type { ActorContext, ActorDef, ActorRef, AnyRef, Result } from '../types.js';
import type { LeaseKeeper } from './leases.js';
import type { Member } from './membership.js';
import { desiredOwner, shardOf } from './placement.js';
import type { Remoting } from './remoting.js';
import type { AcquireResult, LeaseHolder } from './shard-store.js';
import {
  entityPath,
  shardDef,
  ShardInternal,
  type ShardDeliver,
  type ShardEnv,
  type ShardMsg,
} from './shard.js';
import { keyOf } from './table.js';
import { parseRefUri } from './wire.js';

/** What a region needs from its entity type and its node. */
export interface RegionEnv extends ShardEnv {
  readonly shardCount: number;
  readonly host: boolean;
  readonly bufferSize: number;
  /** How often a hosting region looks for shards to hand off. */
  readonly rebalanceMs: number;
  /** How many handoffs a region runs at once while rebalancing. */
  readonly maxHandoffs: number;
  readonly remoting: Remoting;
  /** This node's leases. Only a hosting node has one. */
  readonly keeper: LeaseKeeper | undefined;
  /** The members as this node sees them, itself included. */
  readonly members: () => readonly Member[];
  /** A bug Rehearsal planted on this node's system, if any (T6). */
  readonly plant: Plant | undefined;
  /** Called once the region has stopped, so nothing more is sent to it. */
  readonly onStopped: () => void;
  /** Called as the region starts, with its holder cache, which inspectors read but never change. */
  readonly showHolders: (holders: ReadonlyMap<number, string>) => void;
  /** Called whenever the holder cache changes, so inspectors see shards move. */
  readonly changed: () => void;
}

/** A map that calls `onChange` whenever an entry is added, changed or removed. */
class WatchedMap<K, V> extends Map<K, V> {
  readonly #onChange: () => void;

  constructor(onChange: () => void) {
    super();
    this.#onChange = onChange;
  }

  override set(key: K, value: V): this {
    const changed = !this.has(key) || this.get(key) !== value;
    super.set(key, value);
    if (changed) this.#onChange();
    return this;
  }

  override delete(key: K): boolean {
    const deleted = super.delete(key);
    if (deleted) this.#onChange();
    return deleted;
  }

  override clear(): void {
    const had = this.size > 0;
    super.clear();
    if (had) this.#onChange();
  }
}

/** A message for an entity, on its way to its shard. */
export interface Envelope {
  readonly id: string;
  /** The message, as the codec encoded it. */
  readonly m: string;
  /** The original sender's full path, when it was known. */
  readonly from?: string;
  /** How many times regions have sent it back with `notOwner`. */
  readonly bounces?: number;
}

/** Why a region stops its shards as it stops. */
export type StopReason = 'leaving' | 'downed';

/**
 * What a region gets: from entity refs on its own node, a `deliver` with no `back`. From other
 * regions, a `deliver` with `back` set to the sender's region, and the rest of the protocol.
 */
export type RegionMsg =
  | (Envelope & { readonly t: 'deliver'; readonly back?: AnyRef })
  | {
      readonly t: 'hello';
      readonly shardCount: number;
      readonly host: boolean;
      readonly region: AnyRef;
      readonly reply?: true;
      /** This region says farewell when it leaves, and answers one (0052). Absent before 1.2.1. */
      readonly farewell?: true;
    }
  /** The sender's node is leaving and has handed off every shard: stop routing to it (0052). */
  | { readonly t: 'farewell'; readonly region: AnyRef }
  /** The answer to `farewell`, sent after everything this region sent the leaving one. */
  | { readonly t: 'farewellAck'; readonly region: AnyRef }
  | { readonly t: 'start'; readonly shard: number; readonly back: AnyRef }
  | { readonly t: 'home'; readonly shard: number; readonly holder: string | null }
  | {
      readonly t: 'notOwner';
      readonly shard: number;
      readonly holder: string;
      readonly envelopes: readonly Envelope[];
    }
  | Internal;

type InternalMsg =
  | { readonly t: 'members' }
  | { readonly t: 'retry'; readonly shard: number }
  | {
      readonly t: 'holders';
      readonly shard: number;
      readonly result: Result<readonly LeaseHolder[]>;
    }
  | { readonly t: 'acquired'; readonly shard: number; readonly result: Result<AcquireResult> }
  | { readonly t: 'lost'; readonly shard: number; readonly token: number }
  | { readonly t: 'released'; readonly shard: number }
  | { readonly t: 'rebalance' }
  | { readonly t: 'claim'; readonly result: Result<readonly LeaseHolder[]> }
  | { readonly t: 'stop'; readonly reason: StopReason }
  | { readonly t: 'farewellTimeout' };

/** A message only this node can send its region: none decodes from the wire as one. */
export class Internal {
  constructor(readonly msg: InternalMsg) {}
}

const BACKOFF_MIN_MS = 100;
const BACKOFF_MAX_MS = 2_000;
// A message sent back this many times is a dead letter: its shard is moving faster than it.
const MAX_BOUNCES = 5;
// How many backoffs a region waits for a hello from every up member before it places a shard
// without the silent ones: about a second. A member that never initialises the type costs that
// once per shard, and a hello one round trip, so nodes that start together agree on placement.
const HELLO_WAIT_ATTEMPTS = 4;

/** The region actor's definition. Its routing state lives with the incarnation, not in state. */
export function regionDef(env: RegionEnv): ActorDef<RegionMsg, null> {
  let region: Region | undefined;
  return actor<RegionMsg, null>({
    initial: (ctx) => {
      region = new Region(env, ctx);
      return null;
    },
    receive(state, msg) {
      region?.receive(msg);
      return state;
    },
    onSignal(state, signal, ctx) {
      if (signal.type === 'terminated') region?.shardStopped(signal.ref);
      else if (signal.type === 'postStop') {
        region?.stopped(ctx);
        env.onStopped();
      }
      return state;
    },
  });
}

/** Why a shard this node ran was released. */
type ReleaseReason = 'leaseLost' | 'handoff' | StopReason;

/** A shard this node runs. */
interface Local {
  readonly ref: AnyRef;
  readonly token: number;
  /** Set once the shard is stopping, with why. */
  ending: ReleaseReason | undefined;
  /** It's draining for a handoff: once it stops, the lease goes and its messages follow it. */
  handingOff: boolean;
  /** Its `shardReleased` is published, and its lease released or lost. */
  released: boolean;
}

/** A shard whose messages wait here while the region finds it a home. */
interface Slot {
  buffer: Envelope[];
  /**
   * `idle`: nothing in flight. `checking`: reading the store's holders. `acquiring`: taking the
   * lease. `asking`: waiting for the desired owner's `home`. `waiting`: backing off.
   * `handoff`: the shard is draining here, and then its lease is released.
   */
  phase: 'idle' | 'checking' | 'acquiring' | 'asking' | 'waiting' | 'handoff';
  attempt: number;
  /** Regions that asked this one to start the shard, waiting for `home`. */
  waiters: AnyRef[];
  /** The holder that last sent messages back, which the store may still name for a while. */
  refusedBy: string | undefined;
  /**
   * How many envelopes at the head of `buffer` came back with `notOwner`. They were sent, so
   * they're older than any that never left the buffer, and go back in ahead of those (T7).
   */
  bounced: number;
}

/** What a region knows of the same type's region on another node, from its hello. */
interface Peer {
  readonly uid: number;
  readonly host: boolean;
  /** Its shard count differs, so this region never routes to it or places a shard on it. */
  readonly refused: boolean;
  /** Its hello offered `farewell`, so it answers one, and is waited for when this node leaves. */
  readonly farewell: boolean;
}

class Region {
  readonly #env: RegionEnv;
  readonly #ctx: ActorContext<RegionMsg>;
  readonly #self: { readonly address: string; readonly key: string };
  readonly #prefix: string;
  readonly #holders: Map<number, string>;
  readonly #local = new Map<number, Local>();
  readonly #slots = new Map<number, Slot>();
  readonly #peers = new Map<string, Peer>();
  readonly #greeted = new Set<string>();
  readonly #refs = new Map<string, AnyRef>();
  // Shards being handed off, from the drain until their messages have gone to the new home.
  readonly #handoffs = new Set<number>();
  #members = new Map<string, Member>();
  #stopReason: StopReason = 'leaving';
  // The node is leaving: hand every shard off, say farewell, then stop.
  #leaving = false;
  // Once the shards have gone: the peers whose answer to this region's farewell hasn't come yet.
  #farewell: Set<string> | undefined;
  // Members that said farewell: never routed to again, whatever a stale read of the store says.
  readonly #departed = new Set<string>();

  constructor(env: RegionEnv, ctx: ActorContext<RegionMsg>) {
    this.#env = env;
    this.#ctx = ctx;
    const { address, uid } = env.remoting.self;
    this.#self = { address, key: keyOf(address, uid) };
    this.#prefix = `${env.type}/`;
    this.#holders = new WatchedMap(env.changed);
    env.showHolders(this.#holders);
    // Every region ticks, to greet members it hasn't heard from. Only hosting ones rebalance.
    ctx.timers.startPeriodic('rebalance', new Internal({ t: 'rebalance' }), env.rebalanceMs);
  }

  receive(msg: RegionMsg): void {
    if (msg instanceof Internal) {
      this.#internal(msg.msg);
      return;
    }
    const m = msg as unknown;
    if (!isRecord(m)) {
      this.#ignore('a message that isn’t an object');
      return;
    }
    switch (m.t) {
      case 'deliver':
        this.#onDeliver(m);
        return;
      case 'hello':
        this.#onHello(m);
        return;
      case 'start':
        if (this.#isShard(m.shard) && isRef(m.back)) this.#onStart(m.shard, m.back);
        else this.#ignore('a malformed start');
        return;
      case 'home':
        if (this.#isShard(m.shard) && (m.holder === null || typeof m.holder === 'string')) {
          this.#onHome(m.shard, m.holder);
        } else {
          this.#ignore('a malformed home');
        }
        return;
      case 'notOwner':
        this.#onNotOwner(m);
        return;
      case 'farewell':
        this.#onFarewell(m.region);
        return;
      case 'farewellAck':
        this.#onFarewellAck(m.region);
        return;
      default:
        this.#ignore(`a "${String(m.t)}" message`);
    }
  }

  #internal(msg: InternalMsg): void {
    switch (msg.t) {
      case 'members':
        this.#onMembers();
        return;
      case 'retry':
        this.#onRetry(msg.shard);
        return;
      case 'holders':
        this.#onHolders(msg.shard, msg.result);
        return;
      case 'acquired':
        this.#onAcquired(msg.shard, msg.result);
        return;
      case 'lost':
        this.#onLost(msg.shard, msg.token);
        return;
      case 'released':
        this.#onReleased(msg.shard);
        return;
      case 'rebalance':
        this.#onRebalance();
        return;
      case 'claim':
        this.#onClaim(msg.result);
        return;
      case 'stop':
        this.#onStop(msg.reason);
        return;
      case 'farewellTimeout':
        this.#ctx.stop();
        return;
    }
  }

  // ---- routing ----

  #onDeliver(m: Record<string, unknown>): void {
    const { back } = m;
    if (!isEnvelope(m)) {
      this.#ignore('a malformed deliver');
      return;
    }
    const { id, m: text, from, bounces } = m;
    const envelope: Envelope = {
      id,
      m: text,
      ...(from === undefined ? {} : { from }),
      ...(bounces === undefined ? {} : { bounces }),
    };
    const shard = shardOf(id, this.#env.shardCount);
    if (back === undefined) {
      this.#route(shard, envelope, true);
      return;
    }
    if (!isRef(back)) {
      this.#ignore('a deliver whose back isn’t a ref');
      return;
    }
    // From another region, which thinks this node holds the shard.
    if (this.#deliverLocally(shard, envelope)) return;
    const slot = this.#slots.get(shard);
    // Saying farewell, everything goes back: what waits here is a dead letter once it stops.
    if (this.#farewell === undefined && slot !== undefined && slot.phase !== 'idle') {
      // This region is finding the shard a home already: it may well be here.
      this.#enqueue(shard, envelope, false);
      return;
    }
    asRegion(back).tell({ t: 'notOwner', shard, holder: this.#self.key, envelopes: [envelope] });
  }

  /** Sends `envelope` on towards its shard, or holds it here until the shard has a home. */
  #route(shard: number, envelope: Envelope, begin: boolean): void {
    if (this.#deliverLocally(shard, envelope)) return;
    const holder = this.#holders.get(shard);
    // Never past messages already waiting for the shard (T7): a lookup for another shard can
    // name this one's holder while they wait, and what's sent next would overtake them.
    const waiting = (this.#slots.get(shard)?.buffer.length ?? 0) > 0;
    if (!waiting && holder !== undefined && holder !== this.#self.key && this.#usable(holder)) {
      const region = this.#regionOf(holder);
      if (region !== undefined) {
        region.tell({ t: 'deliver', ...envelope, back: this.#ctx.self });
        return;
      }
    }
    this.#enqueue(shard, envelope, begin);
  }

  /** Hands `envelope` to the local shard, if this node runs it and still holds its lease. */
  #deliverLocally(shard: number, envelope: Envelope): boolean {
    const local = this.#local.get(shard);
    if (local === undefined || local.ending !== undefined) return false;
    if (this.#env.keeper?.holds(this.#lease(shard)) !== true) return false;
    const msg: ShardDeliver =
      envelope.from === undefined
        ? { t: 'deliver', id: envelope.id, m: envelope.m }
        : { t: 'deliver', id: envelope.id, m: envelope.m, from: envelope.from };
    asShard(local.ref).tell(msg);
    return true;
  }

  #enqueue(shard: number, envelope: Envelope, begin: boolean, bounced = false): void {
    const slot = this.#slot(shard);
    if (slot.buffer.length >= this.#env.bufferSize) {
      this.#deadLetter(envelope, 'unreachable');
      return;
    }
    if (bounced) {
      // Ahead of what never left the buffer, which was sent after it: it would overtake them
      // otherwise (T7).
      slot.buffer.splice(slot.bounced, 0, envelope);
      slot.bounced += 1;
    } else {
      slot.buffer.push(envelope);
    }
    if (begin && slot.phase === 'idle') this.#begin(shard, slot);
  }

  #slot(shard: number): Slot {
    let slot = this.#slots.get(shard);
    if (slot === undefined) {
      slot = {
        buffer: [],
        phase: 'idle',
        attempt: 0,
        waiters: [],
        refusedBy: undefined,
        bounced: 0,
      };
      this.#slots.set(shard, slot);
    }
    return slot;
  }

  /** Starts finding the shard a home: first, ask the store who holds it. */
  #begin(shard: number, slot: Slot): void {
    if (slot.buffer.length === 0 && slot.waiters.length === 0) {
      this.#dropSlot(shard);
      return;
    }
    if (this.#local.has(shard)) {
      // Its last incarnation here is still stopping.
      this.#backoff(shard, slot);
      return;
    }
    slot.phase = 'checking';
    this.#ctx.pipeToSelf(
      this.#env.store.holders(this.#prefix),
      (result) => new Internal({ t: 'holders', shard, result }),
    );
  }

  #onHolders(shard: number, result: Result<readonly LeaseHolder[]>): void {
    if (result.ok) this.#learn(result.value);
    const slot = this.#slots.get(shard);
    if (slot?.phase !== 'checking') return;
    if (!result.ok) {
      this.#ctx.log.warn(`sharding: could not read the holders of ${this.#env.type}`, {
        error: result.error,
      });
      this.#backoff(shard, slot);
      return;
    }
    const holder = this.#holders.get(shard);
    if (
      holder !== undefined &&
      holder !== this.#self.key &&
      holder !== slot.refusedBy &&
      this.#usable(holder)
    ) {
      this.#flush(shard, slot);
      return;
    }
    this.#place(shard, slot);
  }

  /** Replaces the cache with the store's holders, keeping the shards this node runs. */
  #learn(holders: readonly LeaseHolder[]): void {
    const seen = new Set<number>();
    for (const { lease, holder } of holders) {
      if (!lease.startsWith(this.#prefix)) continue;
      const shard = Number(lease.slice(this.#prefix.length));
      if (!this.#isShard(shard)) continue;
      seen.add(shard);
      if (!this.#local.has(shard)) this.#holders.set(shard, holder);
    }
    for (const shard of [...this.#holders.keys()]) {
      if (!seen.has(shard) && !this.#local.has(shard)) this.#holders.delete(shard);
    }
  }

  /** Nobody usable holds the shard: its desired owner should take it. */
  #place(shard: number, slot: Slot): void {
    if (slot.attempt < HELLO_WAIT_ATTEMPTS && this.#silentPeers()) {
      this.#backoff(shard, slot);
      return;
    }
    const owner = desiredOwner(this.#lease(shard), this.#candidates());
    if (owner === undefined && this.#leaving) {
      // Nowhere to go: what waits becomes dead letters as the region stops.
      this.#handoffs.delete(shard);
      slot.phase = 'idle';
      this.#checkLeft();
      return;
    }
    if (owner === undefined) {
      this.#backoff(shard, slot);
      return;
    }
    if (owner === this.#self.address) {
      this.#acquire(shard, slot);
      return;
    }
    const member = [...this.#members.values()].find(
      (m) => m.address === owner && m.status === 'up',
    );
    const region = member === undefined ? undefined : this.#regionAt(member.address, member.uid);
    if (region === undefined) {
      this.#backoff(shard, slot);
      return;
    }
    region.tell({ t: 'start', shard, back: this.#ctx.self });
    // The timer is the ask's timeout: no home by then, and the region looks again.
    this.#backoff(shard, slot);
    slot.phase = 'asking';
  }

  #acquire(shard: number, slot: Slot): void {
    const keeper = this.#env.keeper;
    if (keeper === undefined) {
      this.#backoff(shard, slot);
      return;
    }
    slot.phase = 'acquiring';
    this.#ctx.pipeToSelf(
      keeper.acquire(this.#lease(shard)),
      (result) => new Internal({ t: 'acquired', shard, result }),
    );
  }

  #onAcquired(shard: number, result: Result<AcquireResult>): void {
    const slot = this.#slot(shard);
    const waiters = slot.waiters;
    slot.waiters = [];
    let holder: string | null = null;
    if (!result.ok) {
      this.#ctx.log.warn(`sharding: could not acquire ${this.#lease(shard)}`, {
        error: result.error,
      });
    } else if (result.value.acquired) {
      this.#startShard(shard, result.value.token);
      holder = this.#self.key;
    } else {
      holder = result.value.holder;
      this.#holders.set(shard, holder);
    }
    for (const back of waiters) asRegion(back).tell({ t: 'home', shard, holder });
    if (holder === null) {
      this.#backoff(shard, slot);
    } else if (holder === slot.refusedBy) {
      // The holder that sent these back still has the lease in the store, though it has let the
      // shard go: wait a backoff for it to be released or expire, rather than bounce them
      // straight back. Only once, in case it has taken the shard back since.
      slot.refusedBy = undefined;
      this.#backoff(shard, slot);
    } else {
      this.#flush(shard, slot);
    }
    // An acquire sent before the node began leaving, answered after (T7): what waited has gone to
    // the shard, and the shard goes on to its next owner, as the others did.
    const local = this.#local.get(shard);
    if (
      this.#leaving &&
      holder === this.#self.key &&
      local !== undefined &&
      local.ending === undefined
    ) {
      this.#handOff(shard, local, 'leaving');
    }
    this.#checkLeft();
  }

  #startShard(shard: number, token: number): void {
    const env = this.#env;
    env.hooks.publish({
      type: 'shardAcquired',
      entityType: env.type,
      shard,
      node: this.#self.key,
      token,
    });
    const ref = this.#ctx.spawn(shardDef(env, this.#lease(shard)), String(shard), {
      supervision: supervise.resume(),
    });
    this.#ctx.watch(ref);
    this.#local.set(shard, { ref, token, ending: undefined, handingOff: false, released: false });
    this.#holders.set(shard, this.#self.key);
  }

  /** Routes what waited, now the shard has a home. What still can't go backs off and retries. */
  #flush(shard: number, slot: Slot): void {
    const waiting = slot.buffer;
    slot.buffer = [];
    slot.bounced = 0;
    slot.phase = 'idle';
    for (const envelope of waiting) this.#route(shard, envelope, false);
    if (slot.buffer.length > 0) {
      this.#backoff(shard, slot);
      return;
    }
    // A handoff is over once what waited for it has gone on.
    if (this.#handoffs.delete(shard)) this.#checkLeft();
    if (slot.waiters.length === 0) {
      this.#ctx.timers.cancel(retryKey(shard));
      this.#dropSlot(shard);
    }
  }

  #dropSlot(shard: number): void {
    this.#slots.delete(shard);
    if (this.#handoffs.delete(shard)) this.#checkLeft();
  }

  #backoff(shard: number, slot: Slot): void {
    slot.attempt++;
    slot.phase = 'waiting';
    const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** (slot.attempt - 1));
    const delay = Math.round(ceiling * (0.5 + this.#env.hooks.random() / 2));
    this.#ctx.timers.startSingle(retryKey(shard), new Internal({ t: 'retry', shard }), delay);
  }

  #onRetry(shard: number): void {
    const slot = this.#slots.get(shard);
    if (slot === undefined || (slot.phase !== 'waiting' && slot.phase !== 'asking')) return;
    this.#begin(shard, slot);
  }

  #onStart(shard: number, back: AnyRef): void {
    if (this.#local.has(shard)) {
      const holds = this.#local.get(shard)?.ending === undefined;
      asRegion(back).tell({ t: 'home', shard, holder: holds ? this.#self.key : null });
      return;
    }
    if (!this.#env.host || this.#env.keeper === undefined || this.#leaving) {
      asRegion(back).tell({ t: 'home', shard, holder: null });
      return;
    }
    const slot = this.#slot(shard);
    slot.waiters.push(back);
    if (slot.phase === 'acquiring') return;
    this.#ctx.timers.cancel(retryKey(shard));
    this.#acquire(shard, slot);
  }

  #onHome(shard: number, holder: string | null): void {
    if (holder !== null && holder !== this.#self.key && !this.#local.has(shard)) {
      this.#holders.set(shard, holder);
    }
    const slot = this.#slots.get(shard);
    if (slot?.phase !== 'asking') return;
    this.#ctx.timers.cancel(retryKey(shard));
    slot.refusedBy = undefined;
    if (holder === null) this.#backoff(shard, slot);
    else this.#flush(shard, slot);
  }

  #onNotOwner(m: Record<string, unknown>): void {
    const { shard, holder, envelopes } = m;
    if (!this.#isShard(shard) || typeof holder !== 'string' || !Array.isArray(envelopes)) {
      this.#ignore('a malformed notOwner');
      return;
    }
    if (this.#holders.get(shard) === holder) this.#holders.delete(shard);
    const slot = this.#slot(shard);
    slot.refusedBy = holder;
    for (const item of envelopes as unknown[]) {
      if (!isEnvelope(item)) continue;
      const bounces = (item.bounces ?? 0) + 1;
      if (bounces > MAX_BOUNCES) {
        this.#ctx.log.warn(
          `sharding: a message to ${entityPath(this.#env.type, item.id)} came back ${String(bounces)} times`,
          { id: item.id },
        );
        this.#deadLetter(item, 'unreachable');
        continue;
      }
      this.#enqueue(shard, { ...item, bounces }, true, true);
    }
    if (slot.buffer.length === 0 && slot.phase === 'idle' && slot.waiters.length === 0) {
      this.#dropSlot(shard);
    }
  }

  // ---- shards this node runs ----

  #onLost(shard: number, token: number): void {
    const local = this.#local.get(shard);
    if (local?.token !== token || local.released) return;
    // At the deadline, whatever else is going on, a handoff included: the entities stop now.
    local.ending ??= 'leaseLost';
    local.released = true;
    this.#released(shard, token, 'leaseLost');
    this.#holders.delete(shard);
    this.#ctx.stop(local.ref);
  }

  shardStopped(ref: AnyRef): void {
    for (const [shard, local] of this.#local) {
      if (local.ref !== ref) continue;
      this.#local.delete(shard);
      if (local.ending === undefined) {
        // Shards resume after a failure, so only a stop the region didn't ask for gets here.
        this.#ctx.log.error(`sharding: shard ${this.#lease(shard)} stopped by itself`);
        this.#release(shard, local, this.#stopReason);
      }
      if (this.#holders.get(shard) === this.#self.key) this.#holders.delete(shard);
      if (local.handingOff) {
        // Its entities have all stopped: now the lease can go, and then the messages follow.
        if (local.released) this.#onReleased(shard);
        else this.#release(shard, local, local.ending ?? 'handoff', this.#ctx, true);
        return;
      }
      const slot = this.#slots.get(shard);
      if (slot?.phase === 'waiting') this.#begin(shard, slot);
      // A shard that lost its lease while the node was leaving may be the last one it waited
      // for (T7).
      this.#checkLeft();
      return;
    }
  }

  /** The region has stopped, after its shards: their entities are gone, so their leases go. */
  stopped(ctx: ActorContext<RegionMsg>): void {
    for (const [shard, local] of this.#local) {
      if (!local.released) this.#release(shard, local, local.ending ?? this.#stopReason, ctx);
    }
    this.#local.clear();
    this.#handoffs.clear();
    for (const slot of this.#slots.values()) {
      for (const envelope of slot.buffer) this.#deadLetter(envelope, 'stopped');
    }
    this.#slots.clear();
  }

  /**
   * Publishes the shard's release and gives its lease up. With `then`, tells the region
   * `released` once the store has answered, either way, so a handoff can go on.
   */
  #release(
    shard: number,
    local: Local,
    reason: ReleaseReason,
    ctx: ActorContext<RegionMsg> = this.#ctx,
    then = false,
  ): void {
    local.released = true;
    this.#released(shard, local.token, reason);
    const keeper = this.#env.keeper;
    if (keeper === undefined) return;
    const lease = this.#lease(shard);
    const releasing = keeper.release(lease).catch((error: unknown) => {
      // It expires in the store instead.
      this.#env.hooks.log.warn(`sharding: could not release ${lease}`, { error });
    });
    if (then) ctx.pipeToSelf(releasing, () => new Internal({ t: 'released', shard }));
    else internalsOf(ctx).track(releasing);
  }

  #released(shard: number, token: number, reason: ReleaseReason): void {
    this.#env.hooks.publish({
      type: 'shardReleased',
      entityType: this.#env.type,
      shard,
      node: this.#self.key,
      token,
      reason,
    });
  }

  // ---- rebalancing and handoff ----

  /**
   * Hands off shards whose desired owner is now another node, a few at a time. With `remember`,
   * also takes the shards nobody holds that this node should own, so their remembered entities
   * start without waiting for a message.
   */
  #onRebalance(): void {
    this.#greetSilent();
    if (this.#leaving || this.#env.keeper === undefined) return;
    if (this.#env.remember && !this.#silentPeers()) {
      this.#ctx.pipeToSelf(
        this.#env.store.holders(this.#prefix),
        (result) => new Internal({ t: 'claim', result }),
      );
    }
    const candidates = this.#candidates();
    for (const [shard, local] of this.#local) {
      if (this.#handoffs.size >= this.#env.maxHandoffs) return;
      if (local.ending !== undefined) continue;
      const owner = desiredOwner(this.#lease(shard), candidates);
      if (owner !== undefined && owner !== this.#self.address) {
        this.#handOff(shard, local, 'handoff');
      }
    }
  }

  #onClaim(result: Result<readonly LeaseHolder[]>): void {
    if (!result.ok) {
      this.#ctx.log.warn(`sharding: could not read the holders of ${this.#env.type}`, {
        error: result.error,
      });
      return;
    }
    if (this.#leaving) return;
    this.#learn(result.value);
    const held = new Set(result.value.map(({ lease }) => lease));
    const candidates = this.#candidates();
    for (let shard = 0; shard < this.#env.shardCount; shard++) {
      const lease = this.#lease(shard);
      if (held.has(lease) || this.#local.has(shard) || this.#slots.has(shard)) continue;
      if (desiredOwner(lease, candidates) !== this.#self.address) continue;
      this.#acquire(shard, this.#slot(shard));
    }
  }

  /**
   * Starts moving a shard: its messages wait here from now on, and its entities stop once
   * they've handled what they have, a persist included. The lease goes only after that.
   */
  #handOff(shard: number, local: Local, reason: 'handoff' | 'leaving'): void {
    local.ending = reason;
    local.handingOff = true;
    this.#handoffs.add(shard);
    const slot = this.#slot(shard);
    this.#ctx.timers.cancel(retryKey(shard));
    slot.phase = 'handoff';
    asShard(local.ref).tell(new ShardInternal({ t: 'drain' }));
    // Planted (T6): the lease goes now, while the entities may still be finishing what they have.
    if (this.#env.plant === 'early-release') this.#release(shard, local, reason, this.#ctx, true);
  }

  /** A handed-off shard's lease is gone: its desired owner takes it, and what waited follows. */
  #onReleased(shard: number): void {
    const slot = this.#slots.get(shard);
    if (slot?.phase !== 'handoff') return;
    slot.phase = 'idle';
    slot.attempt = 0;
    slot.refusedBy = undefined;
    this.#place(shard, slot);
  }

  #onStop(reason: StopReason): void {
    this.#stopReason = reason;
    if (reason === 'downed') {
      this.#ctx.stop();
      return;
    }
    if (this.#leaving) return;
    this.#leaving = true;
    this.#members = new Map(this.#env.members().map((m) => [keyOf(m.address, m.uid), m]));
    this.#ctx.timers.cancel('rebalance');
    for (const [shard, local] of this.#local) {
      if (local.ending === undefined) this.#handOff(shard, local, 'leaving');
    }
    this.#checkLeft();
  }

  /**
   * A leaving region stops once every shard it held has gone, with its messages, and every
   * acquire it sent has its answer: one granted after the leave began is handed on too (T7).
   */
  #checkLeft(): void {
    if (!this.#leaving || this.#farewell !== undefined) return;
    if (this.#local.size > 0 || this.#handoffs.size > 0) return;
    for (const slot of this.#slots.values()) if (slot.phase === 'acquiring') return;
    this.#sayFarewell();
  }

  // ---- farewell (0052) ----

  /**
   * Tells each peer that answers farewells that this node has gone, and stops once they all have,
   * or after `rebalanceMs`. Until then, what reaches this region goes back to its sender, which
   * sends it on to the shard's new home. Peers on a version without farewell aren't told, or
   * waited for: they route here until they hear the node was removed, as before.
   */
  #sayFarewell(): void {
    const pending = new Set<string>();
    for (const [key, member] of this.#members) {
      if (key === this.#self.key || !this.#hearsFarewell(member)) continue;
      const region = this.#regionAt(member.address, member.uid);
      if (region === undefined) continue;
      pending.add(key);
      region.tell({ t: 'farewell', region: this.#ctx.self });
    }
    this.#farewell = pending;
    if (pending.size === 0) {
      this.#ctx.stop();
      return;
    }
    this.#ctx.timers.startSingle(
      'farewell',
      new Internal({ t: 'farewellTimeout' }),
      this.#env.rebalanceMs,
    );
  }

  /** Whether a member would answer this region's farewell: reachable, and offered it in a hello. */
  #hearsFarewell(member: Member): boolean {
    if (member.status === 'down' || !member.reachable) return false;
    const peer = this.#peers.get(member.address);
    return peer?.uid === member.uid && peer.farewell && !peer.refused;
  }

  /**
   * A peer has handed off every shard and is about to stop: nothing more goes to it. Answered
   * after whatever this region sent it, so that all of that reaches it, and comes back, first.
   */
  #onFarewell(region: unknown): void {
    const address = isRef(region) ? parseRefUri(region.path) : undefined;
    if (address === undefined || address.address === this.#self.address) {
      this.#ignore('a malformed farewell');
      return;
    }
    const key = keyOf(address.address, address.uid);
    this.#departed.add(key);
    for (const [shard, holder] of [...this.#holders]) {
      if (holder === key) this.#holders.delete(shard);
    }
    asRegion(region as AnyRef).tell({ t: 'farewellAck', region: this.#ctx.self });
  }

  #onFarewellAck(region: unknown): void {
    const address = isRef(region) ? parseRefUri(region.path) : undefined;
    if (address === undefined) {
      this.#ignore('a malformed farewellAck');
      return;
    }
    const pending = this.#farewell;
    if (pending?.delete(keyOf(address.address, address.uid)) === true) this.#farewellAnswered();
  }

  /** Stops once no peer that could still answer is waited for. */
  #farewellAnswered(): void {
    const pending = this.#farewell;
    if (pending === undefined) return;
    for (const key of [...pending]) {
      const member = this.#members.get(key);
      if (member === undefined || !this.#hearsFarewell(member)) pending.delete(key);
    }
    if (pending.size === 0) this.#ctx.stop();
  }

  // ---- members and peers ----

  #onMembers(): void {
    this.#members = new Map(this.#env.members().map((m) => [keyOf(m.address, m.uid), m]));
    for (const key of [...this.#departed]) if (!this.#members.has(key)) this.#departed.delete(key);
    // A peer that has gone, or can't be heard, won't answer a farewell.
    this.#farewellAnswered();
    for (const [key, member] of this.#members) {
      if (key === this.#self.key || member.status === 'down' || this.#greeted.has(key)) continue;
      this.#greeted.add(key);
      this.#regionAt(member.address, member.uid)?.tell(this.#hello(false));
    }
    this.#kick();
  }

  /**
   * Says hello again to each up, reachable member whose hello this region hasn't had. Remoting is
   * at most once, so a hello lost both ways, as connections come and go around a restart, would
   * otherwise leave that member out of placement for good (found by T8, decision 0031).
   */
  #greetSilent(): void {
    // Planted (T6): each member is greeted once, so a hello lost both ways is lost for good.
    if (this.#env.plant === 'greets-once') return;
    for (const [key, member] of this.#members) {
      if (key === this.#self.key || member.status !== 'up' || !member.reachable) continue;
      if (this.#peers.get(member.address)?.uid === member.uid) continue;
      this.#regionAt(member.address, member.uid)?.tell(this.#hello(false));
    }
  }

  #hello(reply: boolean): RegionMsg {
    const { shardCount, host } = this.#env;
    const hello = { t: 'hello', shardCount, host, region: this.#ctx.self, farewell: true } as const;
    return reply ? { ...hello, reply: true } : hello;
  }

  #onHello(m: Record<string, unknown>): void {
    const { shardCount, host, region, reply, farewell } = m;
    const address = isRef(region) ? parseRefUri(region.path) : undefined;
    if (
      address === undefined ||
      typeof shardCount !== 'number' ||
      typeof host !== 'boolean' ||
      address.address === this.#self.address
    ) {
      this.#ignore('a malformed hello');
      return;
    }
    const refused = shardCount !== this.#env.shardCount;
    const known = this.#peers.get(address.address);
    this.#peers.set(address.address, {
      uid: address.uid,
      host,
      refused,
      farewell: farewell === true,
    });
    if (refused && !(known?.uid === address.uid && known.refused)) {
      this.#ctx.log.error(
        `sharding: refused ${address.address} for ${this.#env.type}: its shardCount is ` +
          `${String(shardCount)}, and this node's is ${String(this.#env.shardCount)}`,
        { address: address.address, shardCount, expected: this.#env.shardCount },
      );
    }
    const key = keyOf(address.address, address.uid);
    if (reply !== true) asRegion(region as AnyRef).tell(this.#hello(true));
    this.#greeted.add(key);
    this.#kick();
  }

  /** Members or peers changed: shards that were backing off look again now. */
  #kick(): void {
    for (const [shard, slot] of this.#slots) {
      if (slot.phase !== 'waiting') continue;
      this.#ctx.timers.cancel(retryKey(shard));
      this.#begin(shard, slot);
    }
  }

  /** Whether an up, reachable member hasn't said yet whether it hosts the type. */
  #silentPeers(): boolean {
    for (const [key, member] of this.#members) {
      if (key === this.#self.key || member.status !== 'up' || !member.reachable) continue;
      if (this.#peers.get(member.address)?.uid !== member.uid) return true;
    }
    return false;
  }

  /** The addresses that may own a shard: up, reachable from here, and hosting the type. */
  #candidates(): string[] {
    const out: string[] = [];
    for (const [key, member] of this.#members) {
      if (member.status !== 'up' || !member.reachable) continue;
      if (key === this.#self.key) {
        if (this.#env.host && !this.#leaving) out.push(member.address);
        continue;
      }
      const peer = this.#peers.get(member.address);
      if (peer?.uid === member.uid && peer.host && !peer.refused) out.push(member.address);
    }
    return out;
  }

  /**
   * Whether messages can go to the holder: a member this node can reach, that isn't down, and
   * wasn't refused. Messages for a holder this node can't reach wait here and look again, rather
   * than in remoting's buffer until the holder is downed, so a killed holder's shards answer from
   * elsewhere as soon as its lease expires (found by T8, decision 0031).
   */
  #usable(holder: string): boolean {
    const member = this.#members.get(holder);
    if (member === undefined || member.status === 'down' || this.#departed.has(holder)) {
      return false;
    }
    // Planted (T6): a holder this node can't reach still gets its messages, which wait in
    // remoting's buffer until the holder is downed.
    if (!member.reachable && this.#env.plant !== 'routes-unreachable') return false;
    const peer = this.#peers.get(member.address);
    return !(peer?.uid === member.uid && peer.refused);
  }

  #regionOf(holder: string): ActorRef<RegionMsg> | undefined {
    const member = this.#members.get(holder);
    return member === undefined ? undefined : this.#regionAt(member.address, member.uid);
  }

  #regionAt(address: string, uid: number): ActorRef<RegionMsg> | undefined {
    const key = keyOf(address, uid);
    let ref = this.#refs.get(key);
    if (ref === undefined) {
      const { cluster } = this.#env.remoting.self;
      const uri = `troupe://${cluster}@${address}#${String(uid)}/system/sharding/${this.#env.type}`;
      try {
        ref = this.#env.remoting.ref(uri);
      } catch {
        return undefined;
      }
      this.#refs.set(key, ref);
    }
    return asRegion(ref);
  }

  // ---- helpers ----

  #lease(shard: number): string {
    return `${this.#prefix}${String(shard)}`;
  }

  #isShard(value: unknown): value is number {
    return (
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value < this.#env.shardCount
    );
  }

  #deadLetter(envelope: Envelope, reason: 'unreachable' | 'stopped'): void {
    const decoded = this.#env.codec.decode(envelope.m);
    this.#env.hooks.deadLetter(
      entityPath(this.#env.type, envelope.id),
      decoded.ok ? decoded.value : envelope.m,
      reason,
    );
  }

  #ignore(what: string): void {
    this.#ctx.log.warn(`sharding: ${this.#env.type} ignored ${what}`);
  }
}

/** A shard's ref, with its protocol. */
function asShard(ref: AnyRef): ActorRef<ShardMsg> {
  return ref as unknown as ActorRef<ShardMsg>;
}

/** A region's ref, with its protocol: refs from the wire arrive as refs of no protocol. */
function asRegion(ref: AnyRef): ActorRef<RegionMsg> {
  return ref as unknown as ActorRef<RegionMsg>;
}

function retryKey(shard: number): string {
  return `retry-${String(shard)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRef(value: unknown): value is AnyRef {
  return (
    isRecord(value) &&
    typeof value.path === 'string' &&
    typeof value.tell === 'function' &&
    typeof value.ask === 'function'
  );
}

function isEnvelope(value: unknown): value is Envelope {
  if (!isRecord(value)) return false;
  const { id, m, from, bounces } = value;
  return (
    typeof id === 'string' &&
    typeof m === 'string' &&
    (from === undefined || typeof from === 'string') &&
    (bounces === undefined || (typeof bounces === 'number' && Number.isSafeInteger(bounces)))
  );
}
