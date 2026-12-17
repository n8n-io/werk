import type {CoreEvent, ToolRound, TurnStatus, Usage} from '@n8n-loop/protocol';

import type {OutputFormat} from './args.ts';

export interface CliResult {
  sessionId: string | null;
  status: TurnStatus | 'invalid-config';
  model: string | null;
  artifacts: {session?: string; usage?: string};
  text: string;
  usage: Usage & {
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    reasoningTokens?: number;
    calls?: number;
    batching?: {
      batchedRounds: number;
      parallelGroups: number;
      parallelScripts: number;
      rounds: ToolRound[];
    };
    costUnknown?: boolean;
    costEstimated?: boolean;
    knownCostUsd?: number;
    costUsd?: number | null;
  };
  durationMs: number;
  error: string | null;
}

export interface OutputWriter {
  onEvent(event: CoreEvent): void;
  finish(result: CliResult): void;
}

/** Creates an output writer for `text`, `json`, or `stream-json` CLI output modes. */
export function createOutputWriter(
  format: OutputFormat,
  writeStdout: (chunk: string) => void = chunk => {
    process.stdout.write(chunk);
  },
  writeStderr: (chunk: string) => void = chunk => {
    process.stderr.write(chunk);
  },
): OutputWriter {
  const events: CoreEvent[] = [];
  let wroteText = false;
  let lastChar = '';

  return {
    onEvent(event) {
      if (format === 'stream-json') {
        writeStdout(JSON.stringify(event) + '\n');

        return;
      }

      if (format === 'json') {
        events.push(event);

        return;
      }

      if (event.type === 'assistant.delta' && event.text) {
        writeStdout(event.text);
        wroteText = true;
        lastChar = event.text.slice(-1);
      }
    },

    finish(result) {
      const schemaVersion = 1;

      if (format === 'stream-json') {
        writeStdout(
          JSON.stringify({type: 'cli.result', schemaVersion, ...result}) + '\n',
        );

        return;
      }

      if (format === 'json') {
        writeStdout(
          JSON.stringify({schemaVersion, ...result, events}, null, 2) + '\n',
        );

        return;
      }

      if (!wroteText && result.text) {
        writeStdout(result.text);
        lastChar = result.text.slice(-1);
        wroteText = true;
      }

      if (wroteText && lastChar !== '\n') {
        writeStdout('\n');
      }

      if (result.status !== 'completed' && result.error) {
        writeStderr(`Error (${result.status}): ${result.error}\n`);
      }
    },
  };
}
