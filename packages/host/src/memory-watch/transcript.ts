import type {CoreEvent, ScriptStep} from '@n8n-werk/protocol';

/** How much of each tool's input and output is kept: enough to check a fact read from it. */
const INPUT_CHARS = 300;
const OUTPUT_CHARS = 1500;

/**
 * Where a tool call read from, in the form memory entries record it (`evidence.from`): `mcp:<server>/<tool>` for an
 * MCP tool (named `<server>__<tool>` or called through `call_tool`), `web:<url>` for a fetch, `file:<path>` for a
 * read, `command:<cmd>` for a shell command. Undefined when it can't tell.
 */
export function toolSource(
  tool: string,
  input: unknown,
  scriptSteps?: readonly ScriptStep[],
): string | undefined {
  const i = (input && typeof input === 'object' ? input : {}) as Record<
    string,
    unknown
  >;

  const str = (k: string) =>
    typeof i[k] === 'string' ? (i[k] as string) : undefined;

  if (tool === 'run_script' && scriptSteps?.length) {
    const sources = new Set<string>();

    for (const step of scriptSteps) {
      if (!step.subject || step.status !== 'ok') continue;

      if (step.tool === 'call_tool') {
        const dot = step.subject.indexOf('.');
        sources.add(
          dot > 0
            ? `mcp:${step.subject.slice(0, dot)}/${step.subject.slice(dot + 1)}`
            : `mcp:${step.subject}`,
        );
      } else if (step.tool === 'read_file') {
        sources.add(`file:${step.subject}`);
      } else if (step.tool === 'run_command') {
        sources.add(`command:${step.subject.slice(0, 200)}`);
      }
    }

    if (sources.size === 1) return [...sources][0];
  }

  if (tool === 'call_tool' && str('namespace'))
    return `mcp:${str('namespace')}/${str('tool') ?? ''}`.replace(/\/$/, '');
  const mcp = /^(?:mcp__)?([^_]+)__(.+)$/.exec(tool);
  if (mcp) return `mcp:${mcp[1]}/${mcp[2]}`;
  if (/fetch|web|browse/i.test(tool) && str('url')) return `web:${str('url')}`;
  if (tool === 'read_file' && str('path')) return `file:${str('path')}`;
  if (tool === 'run_command' && str('command'))
    return `command:${str('command')!.slice(0, 200)}`;

  return undefined;
}

const brief = (v: unknown, n: number) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v ?? '');

  return (s.length > n ? `${s.slice(0, n)}…` : s).replace(/\s+/g, ' ');
};

/**
 * A thread's events as a plain transcript, turns marked `[turn N]` from 1, for checking a memory entry against where
 * it came from. Keeps what the user said, what tools were called with, what they returned and where from, and what
 * the agent concluded; drops streaming noise.
 */
export function eventsTranscript(events: readonly CoreEvent[]): string {
  const lines: string[] = [];
  const calls = new Map<string, {tool: string; input: unknown}>();
  let turn = 0;
  let assistant = '';

  for (const event of events) {
    switch (event.type) {
      case 'turn.started':
        turn++;
        lines.push(
          event.intent
            ? `[turn ${turn}] User (app): asked to ${event.intent.kind}.`
            : `[turn ${turn}] User: ${event.text.trim()}`,
        );

        break;
      case 'turn.steered':
        lines.push(`[turn ${turn}] User (redirected): ${event.text.trim()}`);
        break;
      case 'turn.replied':
        lines.push(
          `[turn ${turn}] Assistant (quick reply): ${event.text.trim()}`,
        );

        break;
      case 'assistant.delta':
        assistant = (assistant + event.text).slice(-1500);
        break;
      case 'tool.started':
        // Started again with its input once the model finishes writing it; keep the last.
        calls.set(event.callId, {tool: event.tool, input: event.input});
        break;

      case 'tool.finished': {
        const call = calls.get(event.callId);
        const from =
          call && toolSource(call.tool, call.input, event.scriptSteps);

        const head = call
          ? `Tool ${call.tool}(${brief(call.input, INPUT_CHARS)})${from ? ` [from ${from}]` : ''}`
          : 'Tool';

        const body = event.output ?? event.summary;
        lines.push(
          `${head}${event.ok ? '' : ' (failed)'}: ${body.length > OUTPUT_CHARS ? `${body.slice(0, OUTPUT_CHARS)}…` : body}`,
        );

        break;
      }

      case 'turn.finished':
        if (assistant.trim()) lines.push(`Agent: ${assistant.trim()}`);
        assistant = '';
        break;
    }
  }

  return lines.join('\n');
}
