// Task 1, broken: a plain restart, with no backoff, which the check must fail.
import { actor, supervise, type ActorRef, type ActorSystem } from '@kylewillett/troupe';

export type WorkerMsg = { type: 'job'; id: string; fail: boolean; replyTo: ActorRef<string> };

const worker = actor<WorkerMsg, null>({
  initial: null,
  receive(state, msg) {
    if (msg.fail) throw new Error(`job ${msg.id} failed`);
    msg.replyTo.tell(msg.id);
    return state;
  },
});

export function spawnWorker(system: ActorSystem): ActorRef<WorkerMsg> {
  return system.spawn(worker, 'worker', { supervision: supervise.restart() });
}
