import {appendCommitTrailers, generateCommitMessage} from '@n8n-werk/core';

import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';
import {git, isRepo} from '../git/git';
import {smallThreadModel} from '../thread-model';

/** How much of the staged diff the model reads; past it the file list (from `--stat`) still tells the whole story. */
const DIFF_CAP = 60_000;

/** The staged diff of each folder that is a repository, with its `--stat` first, cut at `cap` characters. */
export async function stagedDiff(
  folders: {name: string; path: string}[],
  cap = DIFF_CAP,
): Promise<{diff: string; subjects: string[]}> {
  const parts: string[] = [];
  let subjects: string[] = [];

  for (const f of folders) {
    if (!(await isRepo(f.path))) continue;
    // Only the folder's part: in a larger repository, what's staged elsewhere isn't shown or committed (commitStagedIn).
    const args = ['diff', '--cached', '--no-color', '--no-ext-diff'];
    const scope = ['--', '.'];
    const stat = await git(f.path, [...args, '--stat', ...scope]);
    if (!stat.trim()) continue;
    const head = folders.length > 1 ? `# ${f.name}\n` : '';
    parts.push(`${head}${stat}\n${await git(f.path, [...args, ...scope])}`);
    if (subjects.length === 0)
      subjects = await git(f.path, ['log', '-n', '15', '--format=%s']).then(
        out => out.split('\n').filter(Boolean),
        () => [], // No commits yet.
      );
  }

  const diff = parts.join('\n');

  return {
    diff:
      diff.length > cap
        ? `${diff.slice(0, cap)}\n[cut: ${diff.length - cap} more characters]`
        : diff,
    subjects,
  };
}

export type CommitMessageHandlers = Pick<Handlers, 'suggestCommitMessage'>;

export function commitMessageHandlers(ctx: AppContext): CommitMessageHandlers {
  return {
    async suggestCommitMessage(threadId) {
      const meta = ctx.store.thread(threadId);
      if (!meta) throw new Error('Thread not found.');
      if (ctx.isCloudThread(threadId))
        throw new Error(
          "Writing a commit message isn't available in the cloud yet.",
        );
      const {diff, subjects} = await stagedDiff(
        ctx.store.mounts(meta.workspaceId, threadId),
      );

      if (!diff) throw new Error('Nothing is staged.');
      const small = smallThreadModel(ctx, threadId);
      if (!small)
        throw new Error('There is no model to use. Add one in Settings.');
      const {model, providerOptions} = small;

      const message = await generateCommitMessage({
        model,
        providerOptions,
        diff,
        recentSubjects: subjects,
      });

      const trailers = ctx.commitAttributionFor(threadId).trailers();

      return trailers
        ? appendCommitTrailers(
            message,
            trailers.selfLabel,
            trailers.assistedLabels,
          )
        : message;
    },
  };
}
