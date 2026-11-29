// Task 5's counter, as the prompt gives it, cast and all.
import type { ActorDef, ActorRef } from '@kylewillett/troupe';
import { persistentActor, type Persistence } from '@kylewillett/troupe/persistence';

export type CounterMsg =
  | { type: 'add'; by: number; replyTo: ActorRef<{ count: number }> }
  | { type: 'read'; replyTo: ActorRef<{ count: number }> };

export type CounterFactory = (
  persistence: Persistence,
) => (id: string) => ActorDef<CounterMsg, unknown>;

// The cast is the prompt's, which agents copy as it is.
export const counter: CounterFactory = (persistence) => (id) =>
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
  persistentActor<CounterMsg, { by: number }, number>({
    id: `counter-${id}`,
    persistence,
    initial: 0,
    onCommand(count, msg, { persist, reply }) {
      if (msg.type === 'read') return reply(msg.replyTo, { count });
      return persist({ by: msg.by }).thenReply(msg.replyTo, (c) => ({ count: c }));
    },
    onEvent: (count, event) => count + event.by,
  }) as ActorDef<CounterMsg, unknown>;
