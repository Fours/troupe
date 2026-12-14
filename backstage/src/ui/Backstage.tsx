// Backstage: the tree, the selected actor's details and its timeline, side by side on a wide
// screen and one at a time, behind tabs, on a phone. Each panel says in a sentence what it
// shows, with the technical detail one click away. Its styles are backstage.css, which whoever
// draws it brings: mount.tsx puts them in the page, and the standalone page imports them.

import type { BackstageClient } from '@kylewillett/troupe/backstage';
import { useState, type ReactNode } from 'react';
import type { ActorView } from '../store/store.ts';
import type { Panel } from '../ui-api.ts';
import { Cluster } from './Cluster.tsx';
import { Details } from './Details.tsx';
import { useActorState, useBackstage, usePaced } from './hooks.ts';
import { PANEL_MS } from './pace.ts';
import { Timeline } from './Timeline.tsx';
import { Tree } from './Tree.tsx';

const PANELS: readonly { readonly id: Panel; readonly label: string }[] = [
  { id: 'cluster', label: 'Cluster' },
  { id: 'tree', label: 'Actors' },
  { id: 'details', label: 'Details' },
  { id: 'timeline', label: 'Timeline' },
];

/** What the selected actor's panels draw, paced. */
interface Selected {
  readonly actor: ActorView | undefined;
  readonly now: number;
}

// A new selection, or a new phase, shows at once. Anything else waits its turn (decision 0058).
const SELECTED = {
  intervalMs: PANEL_MS,
  key: ({ actor }: Selected) => `${actor?.path ?? ''}\u0000${actor?.phase ?? ''}`,
  same: (a: Selected, b: Selected) => a.actor === b.actor && a.now === b.now,
};

export interface BackstageProps {
  readonly client: BackstageClient;
  /** The selected actor's path. */
  readonly selected: string | undefined;
  readonly onSelect: (path: string) => void;
  /** Extra words under each panel's heading, such as what the demo's actors are. */
  readonly explain?: Partial<Record<Panel, ReactNode>>;
}

/** The whole inspector, for one client. */
export function Backstage({ client, selected, onSelect, explain = {} }: BackstageProps) {
  const view = useBackstage(client);
  const [tab, setTab] = useState<Panel>('tree');
  // The tree draws every animation frame, so messages are seen to move. The selected actor's
  // panels, whose tables nobody can read at 60 a second, redraw at most four times a second.
  const paced = usePaced(
    { actor: view.actors.find((a) => a.path === selected), now: view.now },
    SELECTED,
  );
  const { actor } = paced;
  // One request for both panels.
  const state = useActorState(
    client,
    actor?.phase === 'stopped' ? undefined : actor?.path,
    actor?.stateVersion ?? 0,
  );
  const { cluster } = view;
  const panels = cluster === null ? PANELS.filter((p) => p.id !== 'cluster') : PANELS;

  const panel = (
    id: Panel,
    title: string,
    words: ReactNode,
    detail: ReactNode,
    body: ReactNode,
  ) => (
    <section
      id={`bs-panel-${id}`}
      className={`bs-panel bs-panel-${id}${tab === id ? ' bs-active' : ''}`}
      aria-labelledby={`bs-heading-${id}`}
    >
      <h2 id={`bs-heading-${id}`}>{title}</h2>
      <p className="bs-explain">
        {words} {explain[id]}
      </p>
      <details className="bs-more">
        <summary>Technical detail</summary>
        {detail}
      </details>
      {body}
    </section>
  );

  return (
    <div className="backstage" data-connection={view.connection}>
      <div className="bs-grid">
        <div role="tablist" aria-label="Backstage panels" className="bs-tabs">
          {panels.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              id={`bs-tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`bs-panel-${id}`}
              onClick={() => {
                setTab(id);
              }}
            >
              {label}
            </button>
          ))}
        </div>

        {cluster !== null &&
          panel(
            'cluster',
            `Cluster: ${cluster.address}`,
            `Several copies of the system, called nodes, share the work. This is how ${cluster.address} sees them: which nodes it can hear, and which node runs each shard. A shard is a slice of the entities, and it lives on one node at a time. When a node goes, its shards start again on the others.`,
            <p>
              Members come from this node's table, with reachability as its own heartbeats see it
              (decision 0028). A shard's owner is the holder of its lease, <code>address#uid</code>{' '}
              (decision 0029): this node's own shards, and the holders its region last learned for
              the others as it routed to them, so a shard nobody here has used shows no owner. A
              shard flashes when its owner changes. Protocol version 2 sends a <code>cluster</code>{' '}
              frame whenever this view changes.
            </p>,
            <Cluster cluster={cluster} />,
          )}

        {panel(
          'tree',
          'Actors',
          'Every row is an actor: a small program with its own mailbox, handling one message at a time. The bar shows how many messages wait for it. A line flashes from sender to receiver as each message is sent.',
          <p>
            The tree under <code>/user</code>, live from the system's events, and on a cluster node
            the sharding tree under <code>/system/sharding</code>: a region per entity type, the
            shards this node runs, and their entities. A row fades out when its actor stops. Message
            events carry the sender's path when it's known (decision 0020), which draws the links.
            Temporary <code>ask</code> refs aren't actors, so they aren't shown.
          </p>,
          view.connected ? (
            <Tree
              actors={view.actors}
              flows={view.flows}
              selected={selected}
              onSelect={(path, open) => {
                onSelect(path);
                if (open) setTab('details');
              }}
            />
          ) : (
            <p className="bs-empty">Connecting…</p>
          ),
        )}

        {panel(
          'details',
          actor === undefined ? 'Details' : `Details: ${actor.name}`,
          'What the picked actor remembers, how busy it has been, and every time it failed and was restarted.',
          <p>
            The state is read with a <code>state</code> request each time a message changes it.
            Waited is the time from going into the mailbox to being taken, and took is the handler's
            time, both in the system's own time. While the actor is busy, this panel redraws four
            times a second, and its messages are the last few of each batch, with a row for those
            left out between them (decision 0058). Backstage only watches: nothing here can change
            an actor (decision 0021).
          </p>,
          <Details actor={actor} now={paced.now} state={state} />,
        )}

        {panel(
          'timeline',
          'Timeline',
          'A persistent actor writes down everything that happens to it as events. Go back to any event to see what it knew then.',
          <p>
            Events come from the journal with <code>timeline</code> requests, and each state from{' '}
            <code>stateAt</code>, which folds the journal's events up to that point as recovery
            does, without touching the live actor. History doesn't change, so both are cached.
          </p>,
          <Timeline
            key={actor?.persistenceId ?? 'none'}
            client={client}
            actor={actor}
            state={state}
          />,
        )}
      </div>
    </div>
  );
}
