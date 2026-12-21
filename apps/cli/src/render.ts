import type {CoreEvent} from '@n8n-werk/protocol';
import {SHOW_PAGE} from '@n8n-werk/protocol/host-api/canvas';
import {SHOW_CODE_GUIDE} from '@n8n-werk/protocol/host-api/code-guide';
import {SHOW_VIEW} from '@n8n-werk/protocol/host-api/view-tool';

import {
  ARTIFACT_TOOLS,
  codeGuideText,
  pageLocation,
  viewText,
} from './artifacts.ts';

/** A tool call's input in a few words: the command, the path, else its JSON cut short. */
function brief(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const fields = input as Record<string, unknown>;

  for (const key of [
    'command',
    'path',
    'url',
    'query',
    'pattern',
    'task',
    'title',
  ])
    if (typeof fields[key] === 'string')
      return (fields[key] as string).split('\n', 1)[0]?.slice(0, 100) ?? '';

  const json = JSON.stringify(input);

  return json.length > 100 ? `${json.slice(0, 99)}…` : json;
}

/**
 * Shows a thread's events in the terminal as they stream: the agent's text as it writes it, a line per tool call and
 * how it ended, what the display tools showed (cards and code guides as text, pages by where they're saved), and how
 * a turn that didn't complete ended.
 */
export interface Renderer {
  /** Ends a line the agent left open, before something else is printed. */
  breakLine(): void;
  event(event: CoreEvent): void;
}

export interface RendererOptions {
  /** The host's data folder, where `show_page` saves pages; absent to name pages without their path. */
  dataDir?: string;
}

export function createRenderer(
  write: (text: string) => void,
  {dataDir}: RendererOptions = {},
): Renderer {
  let lineOpen = false;
  /** The input of display tool calls still running, drawn when they finish. */
  const shown = new Map<string, unknown>();

  const line = (text: string) => {
    if (lineOpen) write('\n');
    lineOpen = false;
    write(`${text}\n`);
  };

  const breakLine = () => {
    if (lineOpen) write('\n');
    lineOpen = false;
  };

  return {
    breakLine,

    event(event) {
      switch (event.type) {
        case 'turn.started':
          line(`> ${event.text}`);
          break;
        case 'assistant.delta':
          if (!event.text) break;
          write(event.text);
          lineOpen = !event.text.endsWith('\n');
          break;
        case 'tool.started':
          // Started again with its input once the model has written the call.
          if (event.input === undefined) break;
          if (ARTIFACT_TOOLS.has(event.tool))
            shown.set(event.callId, {tool: event.tool, input: event.input});
          line(`  › ${event.tool} ${brief(event.input)}`.trimEnd());
          break;

        case 'tool.finished': {
          const call = shown.get(event.callId) as
            | {tool: string; input: unknown}
            | undefined;

          shown.delete(event.callId);

          if (!event.ok) line(`    ✗ ${event.summary}`);
          else if (call?.tool === SHOW_VIEW) line(viewText(call.input));
          else if (call?.tool === SHOW_CODE_GUIDE)
            line(codeGuideText(call.input));
          else if (call?.tool === SHOW_PAGE) {
            const where =
              dataDir &&
              pageLocation(dataDir, event.sessionId, event.callId, call.input);

            line(`    ⧉ Page "${event.summary}"${where ? `: ${where}` : ''}`);
          }

          break;
        }

        case 'approval.resolved':
          if (event.expired) line('  (nobody answered; skipped)');
          break;
        case 'turn.finished':
          if (event.status !== 'completed')
            line(`(${event.status}${event.error ? `: ${event.error}` : ''})`);
          else breakLine();
          break;
      }
    },
  };
}

/** The events of a thread's last `turns` turns, for showing its recent history. */
export function lastTurns(
  events: readonly CoreEvent[],
  turns: number,
): CoreEvent[] {
  let start = events.length;
  let seen = 0;

  for (let i = events.length - 1; i >= 0 && seen < turns; i--)
    if (events[i]?.type === 'turn.started') {
      start = i;
      seen++;
    }

  return seen ? events.slice(start) : [];
}
