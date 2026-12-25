import {constants} from 'node:os';

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/**
 * Runs `stop` when the process is asked to end (Ctrl+C, kill, a closed terminal), then exits. A second signal exits
 * without waiting. Returns a function that puts the default behaviour back.
 */
export function onStopSignal(
  stop: (signal: NodeJS.Signals) => Promise<void>,
): () => void {
  let stopping = false;

  const handle = (signal: NodeJS.Signals) => {
    const code = 128 + constants.signals[signal];
    if (stopping) process.exit(code);
    stopping = true;
    // With the terminal gone, printing fails, and that must not end the clean-up.
    process.stdout.on('error', () => {});
    process.stderr.on('error', () => {});
    void stop(signal)
      .catch((error: unknown) => console.error(error))
      .finally(() => process.exit(code));
  };

  for (const s of SIGNALS) process.on(s, handle);

  return () => {
    for (const s of SIGNALS) process.off(s, handle);
  };
}
