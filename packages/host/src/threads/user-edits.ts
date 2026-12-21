import type {ExtraTools} from '@n8n-werk/core';

/** Past this many files the list stops growing; the oldest drop off. */
const MAX_FILES = 50;

/**
 * Files the user saved in a file tab, by thread, so the thread's agent knows its picture of them is out of date. Kept
 * in memory: after a restart the agent reads files afresh anyway.
 */
export class UserEdits {
  private readonly byThread = new Map<
    string,
    {path: string; created: boolean}[]
  >();

  /**
   * Notes that the user saved a file, given as the agent would name it (its path in the workspace); `created` when the
   * save made it. A file made in this thread stays noted as made, however often it's saved after.
   */
  add(threadId: string, path: string, created = false): void {
    const was = this.byThread.get(threadId) ?? [];
    const made = created || was.some(f => f.path === path && f.created);
    const list = was.filter(f => f.path !== path);
    list.push({path, created: made});
    this.byThread.set(threadId, list.slice(-MAX_FILES));
  }

  list(threadId: string): readonly {path: string; created: boolean}[] {
    return this.byThread.get(threadId) ?? [];
  }

  /** A context section that tells the thread's agent, given again in a reminder whenever the list grows. No tools. */
  guidance(threadId: string): ExtraTools {
    return {
      tools: {},
      sections: [
        {
          slot: 'app',
          title: 'Files the user edited',
          own: true,
          refreshContext: async () => {
            const files = this.list(threadId);
            if (!files.length) return '';

            return [
              "The user changed these files themselves (or created them, where marked), in the app's editor, during this thread. Read a file again before you change it and keep their edits: never write it back from an earlier read.",
              ...files.map(f => `- ${f.path}${f.created ? ' (created)' : ''}`),
            ].join('\n');
          },
        },
      ],
    };
  }
}
