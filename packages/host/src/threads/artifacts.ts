import type {CoreEvent} from '@n8n-werk/protocol';
import {
  artifactKind,
  type ThreadArtifact,
} from '@n8n-werk/protocol/host-api/artifacts';
import {
  CodeGuideInput,
  SHOW_CODE_GUIDE,
} from '@n8n-werk/protocol/host-api/code-guide';
import {previewPages} from '@n8n-werk/protocol/host-api/preview';

/** How many of a project's most recently updated threads listProjectArtifacts reads, so the list stays quick. */
export const RECENT_THREADS = 30;

/** A thread's previews and canvases by group, each at its newest version, as the renderer's collectArtifacts finds them. */
export function artifactsIn(
  events: readonly CoreEvent[],
): Omit<ThreadArtifact, 'threadId' | 'threadTitle' | 'updatedAt'>[] {
  const calls = new Map<string, {tool: string; input: unknown}>();
  const byGroup = new Map<
    string,
    Omit<ThreadArtifact, 'threadId' | 'threadTitle' | 'updatedAt'>
  >();

  for (const e of events) {
    // A call shown while it was being written starts again with its input when it runs.
    if (e.type === 'tool.started' && 'input' in e && artifactKind(e.tool))
      calls.set(e.callId, {tool: e.tool, input: e.input});
    if (e.type !== 'tool.finished' || !e.ok) continue;
    const call = calls.get(e.callId);
    if (!call) continue;
    const parsed =
      call.tool === SHOW_CODE_GUIDE
        ? CodeGuideInput.safeParse(call.input)
        : undefined;

    if (parsed && !parsed.success) continue;
    const guide = parsed?.data;
    const {title, group} = guide
      ? {title: guide.title, group: guide.group ?? guide.title}
      : previewPages(call.input);

    const prior = byGroup.get(group);
    // Delete first so the group moves to where its newest version was shown.
    byGroup.delete(group);
    byGroup.set(group, {
      group,
      title,
      kind: artifactKind(call.tool)!,
      versions: (prior?.versions ?? 0) + 1,
    });
  }

  return [...byGroup.values()].reverse();
}
