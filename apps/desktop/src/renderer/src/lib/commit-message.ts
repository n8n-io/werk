import type {MessageIntent} from '@n8n-werk/protocol';

/**
 * The message asking the agent to commit a thread's changes, which the app has staged already, and push them too when
 * `push` is set. The text is what the model reads; the intent is what marks it as a commit request in the thread, so a
 * message the user types is never mistaken for one.
 */
export function commitRequest(
  paths: string[],
  push = false,
): {text: string; intent: MessageIntent} {
  const files = paths.map(p => `- ${p}`).join('\n');
  const then = push ? '\n\nThen push the commit to the remote.' : '';

  return {
    text:
      'Commit the staged changes with a clear commit message. They are staged already, exactly as they should be ' +
      `committed:\n${files}\n\n` +
      'Read them with `git diff --cached`, then run `git commit -m "<message>"` with no file paths and no `-a`. ' +
      "Don't stage or unstage anything: other threads may be working in these files too, and only the staged part " +
      `is yours.${then}`,
    intent: push ? {kind: 'commit', paths, push} : {kind: 'commit', paths},
  };
}
