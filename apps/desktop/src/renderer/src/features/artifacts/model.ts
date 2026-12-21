import {
  ARTIFACT_TOOLS,
  type ArtifactKind,
  artifactKind,
} from '@n8n-werk/protocol/host-api/artifacts';
import {
  CodeGuideInput,
  SHOW_CODE_GUIDE,
} from '@n8n-werk/protocol/host-api/code-guide';
import {
  type PreviewPage,
  previewPages,
} from '@n8n-werk/protocol/host-api/preview';

import type {Item} from '../transcript/transcript-reducer';

/** One successful presentation call: a version of its artifact. */
interface VersionBase {
  callId: string;
  /** 1-based, in the order they were shown. */
  n: number;
  title: string;
  /** Which of the thread's turns showed it, counted from its user messages. */
  turn: number;
}

export type ArtifactVersion = VersionBase &
  (
    | {kind: 'code-guide'; guide: CodeGuideInput; pages: []}
    | {
        kind: Exclude<ArtifactKind, 'code-guide'>;
        pages: PreviewPage[];
        /** Written as HTML on the design kit: shown in the chat itself, not as a card. */
        inline?: boolean;
      }
  );

/** Every version the thread showed under one group, oldest first. */
export interface Artifact {
  group: string;
  versions: ArtifactVersion[];
}

/** A thread's artifacts by group, and the group of each call. */
export interface Artifacts {
  byGroup: Map<string, Artifact>;
  groupOf: Map<string, string>;
}

export const latest = (a: Artifact): ArtifactVersion => a.versions.at(-1)!;

/**
 * A version the assistant replaced before the turn ended: a try it improved on. Only the turn's last one is shown in
 * the chat; the rest stay reachable from the artifact's tab.
 */
export const supersededInTurn = (a: Artifact, v: ArtifactVersion): boolean =>
  a.versions.some(x => x.n > v.n && x.turn === v.turn);

/**
 * Whether `collectArtifacts` reads the item: the user's messages, which count the turns, and successful presentation
 * calls. The rest of the transcript can change without changing its result.
 */
export function shapesArtifacts(item: Item): boolean {
  return item.kind === 'user'
    ? !item.steered
    : item.kind === 'tool' &&
        item.status === 'ok' &&
        ARTIFACT_TOOLS.has(item.tool);
}

/** Gathers a thread's artifacts from its transcript: each successful call is the next version of its group. */
export function collectArtifacts(items: Item[]): Artifacts {
  const byGroup = new Map<string, Artifact>();
  const groupOf = new Map<string, string>();
  let turn = 0;

  for (const item of items) {
    // A message sent to steer a running turn is part of that turn.
    if (item.kind === 'user' && !item.steered) turn++;

    if (
      item.kind !== 'tool' ||
      item.status !== 'ok' ||
      !ARTIFACT_TOOLS.has(item.tool)
    )
      continue;
    const parsedGuide =
      item.tool === SHOW_CODE_GUIDE
        ? CodeGuideInput.safeParse(item.input)
        : undefined;

    if (parsedGuide && !parsedGuide.success) continue;
    const guide = parsedGuide?.data;
    const {title, group, pages, inline} = guide
      ? {
          title: guide.title,
          group: guide.group ?? guide.title,
          pages: [],
          inline: false,
        }
      : previewPages(item.input);

    const artifact = byGroup.get(group) ?? {group, versions: []};
    const base = {
      callId: item.id,
      n: artifact.versions.length + 1,
      title,
      turn,
    };

    const kind = artifactKind(item.tool)!;
    if (guide)
      artifact.versions.push({...base, kind: 'code-guide', guide, pages: []});
    else if (kind !== 'code-guide')
      artifact.versions.push({...base, kind, pages, inline});

    byGroup.set(group, artifact);
    groupOf.set(item.id, group);
  }

  return {byGroup, groupOf};
}

/** Where an artifact is opened at: a version, or null to follow the newest as new ones arrive, and a page of it. */
export interface ArtifactAt {
  group: string;
  n: number | null;
  page: number;
}

/**
 * An artifact open in its own tab beside the conversation. Unlike tool tabs, which belong to a checkout and live in
 * the main process, these belong to one thread and live in the renderer: they're views of its transcript.
 */
export interface ArtifactTab extends ArtifactAt {
  kind: 'artifact';
  id: string;
}

const PREFIX = 'artifact:';
export const artifactTabId = (group: string): string => PREFIX + group;
export const isArtifactTabId = (id: string): boolean => id.startsWith(PREFIX);

/** The version a tab shows: its pinned one, or the newest. */
export function versionAt(a: Artifact, n: number | null): ArtifactVersion {
  return (n !== null && a.versions.find(v => v.n === n)) || latest(a);
}

/** The message Choose puts in the composer. */
export function choiceText(
  page: PreviewPage,
  v: ArtifactVersion,
  versions: number,
): string {
  return `Let's go with "${page.label}" from "${v.title}"${versions > 1 ? ` (v${v.n})` : ''}.`;
}
