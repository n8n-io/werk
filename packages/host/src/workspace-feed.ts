import {randomUUID} from 'node:crypto';

import type {AppState} from '@n8n-werk/protocol/host-api/types';
import {
  applyWorkspaceDelta,
  diffWorkspace,
  type WorkspaceChanges,
  type WorkspaceCursor,
  type WorkspaceDelta,
  type WorkspaceUpdate,
} from '@n8n-werk/protocol/host-api/workspace-delta';

/** How many changes are kept for windows that fell behind; one further back gets the whole workspace. */
const KEPT = 200;

/**
 * The workspace as windows were last told it, and the changes since: each `changed` pushes only what's different from
 * the push before, and nothing when nothing is.
 */
export class WorkspaceFeed {
  readonly epoch: string;
  private seq = 0;
  private last: AppState | null = null;
  private kept: WorkspaceDelta[] = [];

  constructor(
    private readonly view: () => AppState,
    private readonly push: (update: WorkspaceUpdate) => void,
    epoch: string = randomUUID(),
  ) {
    this.epoch = epoch;
  }

  private get cursor(): WorkspaceCursor {
    return {epoch: this.epoch, seq: this.seq};
  }

  /** Tells windows what changed in the workspace since the last push. */
  changed(): void {
    const update = this.advance();
    if (update) this.push(update);
  }

  /** The way from a window's cursor to the workspace as it is now. */
  since(cursor: WorkspaceCursor | null): WorkspaceChanges {
    this.changed();
    const last = this.last as AppState;

    if (cursor?.epoch === this.epoch) {
      if (cursor.seq === this.seq) return [];
      const from = this.kept.findIndex(d => d.base.seq === cursor.seq);
      if (from >= 0) return this.kept.slice(from);
    }

    return [{kind: 'full', cursor: this.cursor, workspace: last}];
  }

  private advance(): WorkspaceUpdate | null {
    const raw = this.view();

    if (!this.last) {
      // A copy: the view may share objects with the stores, which change them in place.
      const next = structuredClone(raw);
      this.last = next;
      this.seq = 1;

      return {kind: 'full', cursor: this.cursor, workspace: next};
    }

    // `this.last` is already isolated from the stores, so diffing against `raw` catches in-place mutations
    // without cloning unchanged projects and threads.
    const rawDiff = diffWorkspace(this.last, raw);
    if (!rawDiff) return null;

    const diff: Omit<WorkspaceDelta, 'kind' | 'base' | 'cursor'> = {
      ...(rawDiff.workspaces && {
        workspaces: {
          ...rawDiff.workspaces,
          put: rawDiff.workspaces.put.map(p => structuredClone(p)),
        },
      }),
      ...(rawDiff.threads && {
        threads: {
          ...rawDiff.threads,
          put: rawDiff.threads.put.map(t => structuredClone(t)),
        },
      }),
      ...(rawDiff.set && {set: structuredClone(rawDiff.set)}),
    };

    const base = this.cursor;
    this.seq += 1;
    const delta: WorkspaceDelta = {
      kind: 'delta',
      base,
      cursor: this.cursor,
      ...diff,
    };

    this.kept.push(delta);
    if (this.kept.length > KEPT) this.kept.splice(0, this.kept.length - KEPT);
    this.last = applyWorkspaceDelta(this.last, diff);

    return delta;
  }
}
