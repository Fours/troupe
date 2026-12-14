// The /backstage entry point: the inspector protocol, the wire encoding and the in-process source.
// It runs in any runtime (decision 0004). Backstage only watches (decision 0021). coalesceFrames
// thins a busy system's frames for whatever carries them in batches (decision 0058).

export { backstage } from './source.js';
export { coalesceFrames } from './coalesce.js';
export { encode } from './encode.js';
export { PROTOCOL } from './types.js';
export type { WireValue } from './encode.js';
export type {
  ActorInfo,
  ActorStatus,
  BackstageClient,
  BackstageError,
  BackstageOptions,
  BackstageRequest,
  BackstageResponse,
  BackstageSource,
  ClusterInfo,
  CoalesceOptions,
  EntityTypeInfo,
  Frame,
  MemberInfo,
  OmittedActor,
  TimelineEvent,
  WireEvent,
} from './types.js';
