import type {MessageIntent} from '@n8n-werk/protocol';
import type {SharedChoice} from '@n8n-werk/protocol/host-api/inputs';
import type {SharedFile} from '@n8n-werk/protocol/host-api/types';
import {useState} from 'react';

import {commitRequest} from '@/lib/commit-message';
import {telemetry} from '@/lib/telemetry';

import type {GitActions} from './use-git-state';

type Action = {kind: 'commit'; message: string} | {kind: 'agent'};

type Warning =
  /** Files other threads changed too, before a commit; only when the project asks for it. */
  | {kind: 'shared'; action: Action; files: SharedFile[]}
  /** Changes staged before an agent commit, which its plain `git commit` would take too. */
  | {kind: 'staged'; shared: SharedChoice; files: string[]};

/**
 * Committing, by hand or by the agent. When the project asks for it, files other threads changed too are listed first,
 * and the commit waits for the user to say what to do with them; otherwise only this thread's edits to them go in.
 * An agent commit also waits when other changes are staged already, as the agent's commit would take them.
 */
export function useCommitFlow(
  git: GitActions,
  onAskAgent: (message: {text: string; intent: MessageIntent}) => void,
  onDone: () => void,
) {
  const [warning, setWarning] = useState<Warning | null>(null);

  const askAgent = async (
    shared: SharedChoice,
    others?: 'include' | 'unstage',
  ) => {
    const result = await git.stageForAgent(shared, others);
    if (!result) return;
    if (result.otherStaged.length)
      return setWarning({kind: 'staged', shared, files: result.otherStaged});
    onAskAgent(commitRequest(result.staged));
    telemetry.track('commit_created', {
      generated_message: false,
      source: 'agent',
    });

    onDone();
  };

  const run = async (action: Action, shared: SharedChoice) => {
    if (action.kind === 'agent') return askAgent(shared);

    if (await git.commit(action.message, shared)) {
      telemetry.track('commit_created', {
        generated_message: false,
        source: 'user',
      });

      onDone();
    }
  };

  const start = async (action: Action) => {
    setWarning(null);

    if (git.warnShared) {
      const files = await git.sharedChanges();
      if (files.length) return setWarning({kind: 'shared', action, files});
    }

    await run(action, 'own');
  };

  return {
    warning,
    commit: (message: string) => start({kind: 'commit', message}),
    agentCommit: () => start({kind: 'agent'}),
    cancel: () => setWarning(null),
    /** Goes ahead with the user's choice for the files other threads changed too. */
    chooseShared: (choice: SharedChoice) => {
      if (warning?.kind !== 'shared') return;
      setWarning(null);
      void run(warning.action, choice);
    },
    /** Goes ahead with the agent commit, keeping the changes staged before in it or unstaging them. */
    chooseStaged: (others: 'include' | 'unstage') => {
      if (warning?.kind !== 'staged') return;
      setWarning(null);
      void askAgent(warning.shared, others);
    },
  };
}
