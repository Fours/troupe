import type { ActorDef } from './types.js';

/**
 * Defines an actor: an initial state and a reducer (decision 0001). Returns the definition
 * unchanged. It exists so TypeScript infers and checks the message type `M` and the state type `S`
 * in one place.
 *
 * State is plain data, such as the number here: see {@link ActorDef}.
 *
 * @example
 * ```ts
 * import { actor, type ActorRef } from '@kylewillett/troupe';
 *
 * type CounterMsg = { type: 'inc'; by: number } | { type: 'get'; replyTo: ActorRef<number> };
 *
 * const counter = actor<CounterMsg, number>({
 *   initial: 0,
 *   receive(count, msg) {
 *     if (msg.type === 'inc') return count + msg.by;
 *     msg.replyTo.tell(count);
 *     return count;
 *   },
 * });
 * ```
 */
export function actor<M, S>(def: ActorDef<M, S>): ActorDef<M, S> {
  return def;
}
