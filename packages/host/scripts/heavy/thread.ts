/**
 * Builds one thread's events and history the way a real session writes them: turns of steps, each step a model
 * reply with tool calls and their results, subagents, background jobs, observational memory's compactions, and the
 * marks it leaves on the history.
 */
import type {CoreEvent} from '@n8n-werk/protocol';

import type {History, ThreadData} from '../../src/stores/workspace/types';
import {
  type Command,
  commandResult,
  filePath,
  markdownAnswer,
  ordinaryCommand,
  paragraph,
  Rand,
  sentence,
  sourceLines,
  TRAPS,
  type TrapName,
  words,
} from './content';

type Message = History[number];
type Part = Record<string, unknown>;
type Event = Record<string, unknown> & {type: string};

/** The tools a step calls, weighted as in the six largest real threads (run_command is nearly half). */
const TOOL_WEIGHTS = {
  run_command: 45,
  read_file: 18,
  multi_edit: 8,
  edit_file: 7,
  search: 6,
  write_file: 4,
  call_tool: 2.5,
  browser_run: 1,
  spawn_agent: 1.2,
  memory: 0.3,
  read_history: 0.6,
};

const SYSTEM_TOKENS = 26_000;
const CONTEXT_WINDOW = 200_000;
/** Memory compacts the conversation once it's this many tokens, as it does near a 200k window. */
const COMPACT_AT = 130_000;

const RUNTIME = {
  model: {id: 'fake/heavy-main', name: 'Heavy main', providerName: 'Fake'},
  effort: 'medium',
  contextWindow: CONTEXT_WINDOW,
  policy: 'yolo',
  network: 'full',
  placement: 'local',
  subagentModel: null,
  observerModel: null,
  smallModel: null,
  memoryWatch: 'on',
  messageWhileRunning: 'steer',
};

export interface ThreadPlan {
  id: string;
  /** Roughly how big the saved thread should get, in bytes of JSON. */
  bytes: number;
  startedAt: number;
  cwd: string;
  /** Cases from TRAPS to run as commands somewhere in the thread. */
  traps: TrapName[];
  /** Leave the last turn running, cut off at a trap command, as when the app quits or hangs mid-command. */
  interrupted?: boolean;
}

export interface BuiltThread {
  data: ThreadData;
  /** The running turn's journal, for an interrupted thread. */
  journal?: {
    events: CoreEvent[];
    checkpoint: {at: number; messages: Message[]; pending: []};
    pid: number;
  };
  turns: number;
  updatedAt: number;
}

export function buildThread(plan: ThreadPlan, r: Rand): BuiltThread {
  return new ThreadBuilder(plan, r).build();
}

class ThreadBuilder {
  private events: Event[] = [];
  private history: Message[] = [];
  private seq = 0;
  private now: number;
  /** Bytes written so far, counting each output twice (event and history) as the file does. */
  private bytes = 0;
  /** Tokens the model is sent: the conversation since the last compaction, and the system part. */
  private conversationTokens = 0;
  private observationLog = '';
  private observations = 0;
  private turns = 0;
  private traps: TrapName[];
  private running: {
    jobId: string;
    callId: string;
    command: string;
    startedAt: number;
  }[] = [];

  constructor(
    private plan: ThreadPlan,
    private r: Rand,
  ) {
    this.now = Math.round(plan.startedAt);
    this.traps = [...plan.traps];
  }

  build(): BuiltThread {
    while (
      this.bytes < this.plan.bytes ||
      this.traps.length > (this.plan.interrupted ? 1 : 0)
    )
      this.turn();

    let journal: BuiltThread['journal'];
    if (this.plan.interrupted) journal = this.interruptedTurn();

    return {
      data: {
        history: this.history,
        events: this.events as unknown as CoreEvent[],
      },
      journal,
      turns: this.turns,
      updatedAt: this.now,
    };
  }

  // --- Events and messages ----------------------------------------------------------------------------------------

  private emit(type: string, fields: Record<string, unknown> = {}): Event {
    const e = {type, ...fields, sessionId: this.plan.id, seq: this.seq++};
    this.events.push(e);
    this.bytes += 60 + jsonLength(fields);

    return e;
  }

  private push(message: Message): number {
    this.history.push(message);
    const size = jsonLength(message);
    this.bytes += size;
    this.conversationTokens += Math.round(size / 3.6);

    return this.history.length - 1;
  }

  private tick(ms: number): void {
    // Whole milliseconds, as Date.now() gives: the database refuses fractions.
    this.now += Math.round(ms);
  }

  private marks(index: number): Record<string, unknown> {
    const m = this.history[index] as {
      providerOptions?: {rokura?: Record<string, unknown>};
    };

    m.providerOptions ??= {};
    m.providerOptions.rokura ??= {};

    return m.providerOptions.rokura;
  }

  private contextUpdated(outputTokens: number): void {
    const input = SYSTEM_TOKENS + this.conversationTokens;
    this.emit('context.updated', {
      contextTokens: input + outputTokens,
      breakdown: {
        system: 6700,
        rules: 7400,
        tools: 7200,
        skills: 3600,
        mcp: 3700,
        mcpServers: [],
        conversation: this.conversationTokens,
      },
      step: {
        inputTokens: input,
        outputTokens,
        cacheReadTokens: Math.round(input * 0.9),
        cacheWriteTokens: Math.round(input * 0.1),
        reasoningTokens: Math.round(outputTokens / 3),
      },
    });
  }

  /**
   * What the app last told the model, whole on every user message as it has it in memory: saving leaves out what repeats.
   * The environment, which comes first, has today's date in it, so it changes in any thread that goes on for days.
   */
  private context(): Record<string, string> {
    const today = new Date(this.now).toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });

    return {
      Environment: `- Workspace root: ${this.plan.cwd}\n- Today's date: ${today}`,
      Skills: '- review: Review a change\n- release: Cut a release',
      'Tool catalog': '- github: Issues and pull requests',
    };
  }

  // --- Turns ------------------------------------------------------------------------------------------------------

  private turn(): void {
    const first = this.history.length === 0;
    const text = first
      ? `${paragraph(this.r, 2)} Start with ${filePath(this.r)}.`
      : this.r.pick([
          'go on',
          'what could be the cause for this',
          `can you check ${filePath(this.r)} too?`,
          'run the tests again',
          paragraph(this.r, this.r.int(1, 3)),
        ]);

    this.turns++;
    this.tick(this.r.int(60_000, 3_600_000));
    const startedAt = this.now;
    const usage = {inputTokens: 0, outputTokens: 0};

    this.emit('turn.started', {text, at: this.now, runtime: RUNTIME});
    const content: Part[] = [];
    if (first)
      content.push({type: 'text', text: contextBlock(this.r, this.plan.cwd)});
    content.push({type: 'text', text});
    const user = this.push({role: 'user', content} as unknown as Message);
    Object.assign(
      this.marks(user),
      first
        ? {
            at: this.now,
            context: this.context(),
            contextFull: true,
          }
        : {at: this.now, context: this.context()},
    );

    // A compaction at the end of the last turn: this turn starts from it.
    const lastObservation = this.history.findLastIndex(
      (m, i) => i < user && Boolean(marksOf(m).observation),
    );

    if (lastObservation === user - 1)
      this.marks(user).resume = {
        from: user,
        observation: lastObservation,
        changed: [],
      };

    if (this.r.chance(0.5))
      this.emit('memory.recalled', {
        moment: 'turn',
        entries: [
          {id: `m_${this.r.uuid()}`, text: sentence(this.r), where: 'project'},
        ],
      });

    // Median 6, mean ~24 steps a turn, as in real threads: most turns are short, a few run for hours.
    const steps = this.r.tail(6, 160);

    for (let s = 0; s < steps; s++) {
      const out = this.step(usage);
      if (this.conversationTokens + SYSTEM_TOKENS > COMPACT_AT)
        this.compact(true);
      if (out === 'done') break;
    }

    // The answer.
    const answer = markdownAnswer(this.r, this.r.tail(1200, 6000));
    this.tick(this.r.int(3000, 30_000));
    for (const chunk of chunks(answer, this.r.int(1, 6)))
      this.emit('assistant.delta', {text: chunk});
    this.contextUpdated(Math.round(answer.length / 4));
    this.push({
      role: 'assistant',
      content: [reasoning(this.r), {type: 'text', text: answer}],
    } as Message);

    usage.inputTokens += SYSTEM_TOKENS + this.conversationTokens;
    usage.outputTokens += Math.round(answer.length / 4);
    this.emit('turn.finished', {
      status: 'completed',
      usage,
      durationMs: this.now - startedAt,
    });

    // Memory observes at the end of some turns too.
    if (this.conversationTokens > 40_000 && this.r.chance(0.3))
      this.compact(false);
  }

  /** One model reply and its tool calls. */
  private step(usage: {
    inputTokens: number;
    outputTokens: number;
  }): 'more' | 'done' {
    const calls = this.r.weighted({1: 70, 2: 20, 3: 7, 5: 3});
    const plans = Array.from({length: Number(calls)}, () => this.toolPlan());
    const say = this.r.chance(0.2) ? sentence(this.r) : undefined;

    for (const p of plans)
      this.emit('tool.started', {callId: p.callId, tool: p.tool});
    const outputTokens = this.r.tail(180, 4000);
    this.tick(this.r.int(1500, 25_000));
    this.contextUpdated(outputTokens);
    usage.inputTokens += SYSTEM_TOKENS + this.conversationTokens;
    usage.outputTokens += outputTokens;
    if (say) this.emit('assistant.delta', {text: say});

    const parts: Part[] = [];
    if (this.r.chance(0.6)) parts.push(reasoning(this.r));
    if (say) parts.push({type: 'text', text: say});

    for (const p of plans) {
      this.emit('tool.started', {
        callId: p.callId,
        tool: p.eventTool ?? p.tool,
        input: p.input,
      });

      parts.push({
        type: 'tool-call',
        toolCallId: p.callId,
        toolName: p.tool,
        input: p.callInput ?? p.input,
      });
    }

    this.push({role: 'assistant', content: parts} as Message);

    const results: Part[] = [];

    for (const p of plans) {
      p.run?.();
      this.tick(p.ms);
      this.emit('tool.finished', {
        callId: p.callId,
        ok: p.ok,
        summary: p.summary,
        output: p.output,
      });

      results.push({
        type: 'tool-result',
        toolCallId: p.callId,
        toolName: p.tool,
        output: {type: 'text', value: p.output},
      });
    }

    this.push({role: 'tool', content: results} as Message);

    return this.bytes >= this.plan.bytes && this.traps.length === 0
      ? 'done'
      : 'more';
  }

  private toolPlan(): ToolPlan {
    const callId = this.r.callId();
    if (
      this.traps.length > (this.plan.interrupted ? 1 : 0) &&
      this.r.chance(0.15)
    )
      return this.commandPlan(callId, TRAPS[this.traps.shift()!](this.r));
    if (this.running.length && this.r.chance(0.08)) return this.jobPlan(callId);
    const tool = this.r.weighted(TOOL_WEIGHTS);
    const r = this.r;

    switch (tool) {
      case 'run_command':
        return this.commandPlan(
          callId,
          ordinaryCommand(r, r.tail(500, 30_000)),
          r.chance(0.03),
        );

      case 'read_file': {
        const path = filePath(r);
        const lines = r.tail(30, 1200);
        const output = sourceLines(r, lines);

        return {
          callId,
          tool,
          input: {path, limit: lines},
          output,
          summary: `Read ${path}`,
          ok: true,
          ms: r.int(5, 60),
        };
      }

      case 'edit_file':
      case 'multi_edit':

      case 'write_file': {
        const path = filePath(r);
        const body = sourceLines(r, r.tail(20, 300)).replace(/^\s*\d+\t/gm, '');
        const input =
          tool === 'write_file'
            ? {path, content: body}
            : tool === 'edit_file'
              ? {
                  path,
                  old_string: body.slice(0, body.length >> 1),
                  new_string: body,
                }
              : {
                  path,
                  edits: [
                    {old_string: body.slice(0, 200), new_string: body},
                    {old_string: words(r, 6), new_string: words(r, 8)},
                  ],
                };

        return {
          callId,
          tool,
          input,
          output: `Edited ${path}.`,
          summary: `Edited ${path}`,
          ok: true,
          ms: r.int(5, 40),
        };
      }

      case 'search': {
        const pattern = `${r.pick(['function ', 'export ', '\\b'])}${words(r, 1)}`;
        const output = Array.from(
          {length: r.tail(12, 200)},
          () => `${filePath(r)}:${r.int(1, 900)}:${words(r, r.int(4, 12))}`,
        ).join('\n');

        return {
          callId,
          tool,
          input: {pattern, glob: '*.ts'},
          output,
          summary: `Searched for /${pattern}/`,
          ok: true,
          ms: r.int(20, 400),
        };
      }

      case 'call_tool': {
        const output = JSON.stringify({
          results: Array.from({length: r.int(3, 30)}, () => ({
            id: r.uuid(),
            title: words(r, 5),
            body: paragraph(r),
          })),
        });

        return {
          callId,
          tool,
          eventTool: 'mcp__linear__list_issues',
          input: {
            namespace: 'linear',
            tool: 'list_issues',
            arguments: {query: words(r, 2), limit: 25},
          },
          output,
          summary: 'linear › list_issues',
          ok: true,
          ms: r.int(300, 3000),
        };
      }

      case 'browser_run': {
        const output = JSON.stringify({
          value: Array.from({length: r.int(5, 80)}, () => ({
            tag: r.pick(['div', 'button', 'li']),
            text: words(r, 4),
          })),
        });

        return {
          callId,
          tool,
          input: {
            title: 'Inspect page items',
            script: `return await page.eval(() => [...document.querySelectorAll('${r.pick(['li', 'button', '[role=row]'])}')].map(e => e.textContent));`,
          },
          output,
          summary: 'Inspect page items',
          ok: true,
          ms: r.int(30, 500),
        };
      }

      case 'spawn_agent':
        return this.agentPlan(callId);
      case 'memory':
        return {
          callId,
          tool,
          input: {action: 'search', query: words(r, 3)},
          output: Array.from(
            {length: r.int(1, 8)},
            () => `- ${sentence(r)} [id: m_${r.uuid()}]`,
          ).join('\n'),
          summary: 'entries',
          ok: true,
          ms: r.int(20, 200),
        };
      default:
        return {
          callId,
          tool,
          input: {search: words(r, 1)},
          output: markdownAnswer(r, r.tail(2000, 20_000)),
          summary: 'Read earlier turns',
          ok: true,
          ms: r.int(20, 300),
        };
    }
  }

  private commandPlan(
    callId: string,
    c: Command,
    background = false,
  ): ToolPlan {
    const input: Record<string, unknown> = {command: c.command};
    if (c.description) input.description = c.description;

    if (background) {
      const jobId = `job_${this.r.id(6, '0123456789abcdef')}`;
      input.background = true;
      input.description = `Dev server on port ${this.r.int(3000, 9999)}`;

      return {
        callId,
        tool: 'run_command',
        input,
        ok: true,
        summary: `\`${c.command.slice(0, 120)}\` → running in the background`,
        output: `Started as job ${jobId}. The user watches its output live. Wait for it once with command_output (job: "${jobId}"); stop it with command_stop when you're done with it. All of its output goes to /tmp/n8n-werk-tool-output/${jobId}.log.`,
        ms: 200,
        run: () => {
          const job = {jobId, callId, command: c.command, startedAt: this.now};
          this.running.push(job);
          this.emit('job.updated', {
            ...job,
            state: 'running',
            logFile: `/tmp/n8n-werk-tool-output/${jobId}.log`,
          });
        },
      };
    }

    return {
      callId,
      tool: 'run_command',
      input,
      ok: c.exitCode === 0,
      summary: `\`${c.command.length > 200 ? c.command.slice(0, 200) + '…' : c.command}\` → exit code ${c.exitCode}`,
      output: commandResult(c),
      ms: this.r.tail(1500, 600_000),
    };
  }

  /** command_output or command_stop on a background job, which ends it. */
  private jobPlan(callId: string): ToolPlan {
    const job = this.running.shift()!;
    const stop = this.r.chance(0.4);
    const output = ordinaryCommand(this.r, this.r.tail(1500, 20_000)).output;

    return {
      callId,
      tool: stop ? 'command_stop' : 'command_output',
      input: {job: job.jobId},
      ok: true,
      summary: stop
        ? `Stopped ${job.jobId}`
        : `${job.command.split(' ')[0]} exited 0`,
      output,
      ms: stop ? 50 : this.r.int(1000, 120_000),
      run: () =>
        this.emit('job.updated', {
          ...job,
          state: stop ? 'stopped' : 'exited',
          exitCode: stop ? null : 0,
          endedAt: this.now,
          output: output.slice(-2000),
          logFile: `/tmp/n8n-werk-tool-output/${job.jobId}.log`,
        }),
    };
  }

  /** A subagent: its own steps and tool calls as agent.* events, and its report as the call's result. */
  private agentPlan(callId: string): ToolPlan {
    const r = this.r;
    const description = `Map ${words(r, 3)}`;
    const task = paragraph(r, r.int(4, 12));
    const report = markdownAnswer(r, r.tail(4000, 14_000));
    const started = this.now;

    return {
      callId,
      tool: 'spawn_agent',
      input: {description, task},
      ok: true,
      summary: description,
      output: report,
      ms: 0,
      run: () => {
        this.emit('agent.started', {
          agentId: callId,
          agent: 'general',
          description,
          task,
          model: 'Heavy small',
          callId,
        });

        const usage = {inputTokens: 0, outputTokens: 0};

        for (let s = 0, n = r.tail(18, 80); s < n; s++) {
          const step = {
            inputTokens: 8000 + s * 1500,
            outputTokens: r.int(80, 900),
            cacheReadTokens: 6000 + s * 1400,
            cacheWriteTokens: 1200,
          };

          usage.inputTokens += step.inputTokens;
          usage.outputTokens += step.outputTokens;
          this.emit('agent.step', {agentId: callId, step, callId});

          for (let t = 0, calls = r.int(1, 3); t < calls; t++) {
            const toolCallId = r.callId();
            const tool = r.pick([
              'run_command',
              'read_file',
              'search',
              'list_files',
            ]);

            const subject =
              tool === 'run_command'
                ? ordinaryCommand(r, 10).command
                : filePath(r);

            this.emit('agent.tool', {
              agentId: callId,
              toolCallId,
              tool,
              subject,
              status: 'running',
              callId,
            });

            this.tick(r.int(500, 8000));
            this.emit('agent.tool', {
              agentId: callId,
              toolCallId,
              tool,
              status: 'ok',
              summary:
                tool === 'run_command'
                  ? `\`${subject}\` → exit code 0`
                  : `Read ${subject}`,
              callId,
            });
          }
        }

        this.emit('agent.finished', {
          agentId: callId,
          status: 'completed',
          usage,
          durationMs: this.now - started,
          callId,
        });
      },
    };
  }

  // --- Memory -----------------------------------------------------------------------------------------------------

  /**
   * Observational memory writes an observation on the last message it covers. Mid-turn it resumes from there at once;
   * at the end of a turn, the next turn's user message resumes from it.
   */
  private compact(midTurn: boolean): void {
    const at = this.history.length - 1;
    const r = this.r;
    const before = SYSTEM_TOKENS + this.conversationTokens;

    this.observations++;
    this.emit('memory.updated', {
      phase: 'observing',
      messages: at + 1,
      forced: midTurn,
    });

    // The log grows with every observation and is rewritten (reflected) now and then, as the Reflector does.
    const reflected = this.observationLog.length > 60_000;
    if (reflected) this.observationLog = this.observationLog.slice(-20_000);
    this.observationLog += `\n\nDate: Nov ${r.int(1, 23)}, 2026\n\n${Array.from({length: r.int(6, 20)}, () => `* ${r.pick(['🔴', '🟡', '✅'])} (${r.int(10, 23)}:${r.int(10, 59)}) ${sentence(r)}\n  * -> ${sentence(r)}`).join('\n')}`;
    const tokens = Math.round(this.observationLog.length / 3.6);
    this.tick(r.int(8000, 30_000));
    this.emit('memory.updated', {
      phase: 'observed',
      reflected,
      tokensBefore: Math.max(0, tokens - 1200),
      tokensAfter: tokens,
      step: {
        inputTokens: r.int(30_000, 70_000),
        outputTokens: r.int(600, 2400),
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      model: 'fake/heavy-small',
      durationMs: r.int(8000, 30_000),
      messages: at + 1,
    });

    const files: Record<string, string> = {};
    for (let i = 0; i < r.int(3, 25); i++)
      files[filePath(r)] = r.id(16, '0123456789abcdef');
    Object.assign(this.marks(at), {
      observation: {
        observations: this.observationLog,
        tokens,
        currentTask: `- Primary: ${sentence(r)}`,
        suggestedResponse: sentence(r),
        workingSet: `Plan\n${Array.from({length: r.int(2, 6)}, (_, i) => `- [${i < 2 ? 'x' : ' '}] ${i + 1}: ${sentence(r)}`).join('\n')}`,
        covers: at + 1,
        at: this.now,
        files,
        reflected,
        model: 'fake/heavy-small',
      },
    });

    this.conversationTokens = tokens;

    if (midTurn) {
      this.marks(at).resume = {from: at + 1, observation: at, changed: []};
      this.emit('memory.updated', {
        phase: 'resumed',
        reason: 'limit',
        midTurn: true,
        tokensBefore: before,
        tokensAfter: SYSTEM_TOKENS + tokens,
      });
    }
  }

  // --- A turn cut off mid-command ---------------------------------------------------------------------------------

  /**
   * The last turn as a journal, cut off while the last trap command (Craig's ssh one by default) was running: the
   * thread opens interrupted, and recovery answers the call that never finished.
   */
  private interruptedTurn(): BuiltThread['journal'] {
    const at = this.history.length;
    const firstSeq = this.seq;
    this.tick(this.r.int(60_000, 600_000));
    const text = 'continue where you left off and query the counts on the box';
    this.emit('turn.started', {text, at: this.now, runtime: RUNTIME});
    const messages: Message[] = [
      {
        role: 'user',
        content: [{type: 'text', text}],
        providerOptions: {rokura: {at: this.now}},
      } as Message,
    ];

    const callId = this.r.callId();
    const c = TRAPS[this.traps.shift() ?? 'sshPython'](this.r);
    this.emit('tool.started', {callId, tool: 'run_command'});
    this.contextUpdated(900);
    this.emit('tool.started', {
      callId,
      tool: 'run_command',
      input: {command: c.command, description: c.description},
    });

    messages.push({
      role: 'assistant',
      content: [
        reasoning(this.r),
        {
          type: 'tool-call',
          toolCallId: callId,
          toolName: 'run_command',
          input: {command: c.command, description: c.description},
        },
      ],
    } as Message);

    const events = this.events.splice(
      this.events.findIndex(e => e.seq === firstSeq),
    ) as unknown as CoreEvent[];

    return {events, checkpoint: {at, messages, pending: []}, pid: 999_999};
  }
}

interface ToolPlan {
  callId: string;
  /** The tool the model called. */
  tool: string;
  /** What the event shows, when it differs, as call_tool shows the MCP tool it reached. */
  eventTool?: string;
  input: Record<string, unknown>;
  callInput?: Record<string, unknown>;
  output: string;
  summary: string;
  ok: boolean;
  ms: number;
  /** Emits what happens while it runs: subagent steps, job updates. */
  run?: () => void;
}

function marksOf(m: Message): Record<string, unknown> {
  return ((m as {providerOptions?: {rokura?: Record<string, unknown>}})
    .providerOptions?.rokura ?? {}) as Record<string, unknown>;
}

/** An Anthropic thinking block: empty text and an opaque signature, as real history keeps them. */
function reasoning(r: Rand): Part {
  return {
    type: 'reasoning',
    text: '',
    providerOptions: {
      anthropic: {
        signature: r.id(
          r.tail(900, 4000),
          'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
        ),
      },
    },
  };
}

function contextBlock(r: Rand, cwd: string): string {
  return `<context>\n# Environment\n- Workspace root: ${cwd}\n- Platform: darwin\n\n# Skills\n${Array.from({length: 8}, () => `- ${words(r, 1)}: ${sentence(r)}`).join('\n')}\n\n# Long-term memory\n<memory>\n${Array.from({length: 40}, () => `- ${sentence(r)} [id: m_${r.uuid()}]`).join('\n')}\n</memory>\n</context>`;
}

function chunks(text: string, n: number): string[] {
  const size = Math.ceil(text.length / n);

  return Array.from({length: n}, (_, i) =>
    text.slice(i * size, (i + 1) * size),
  ).filter(Boolean);
}

function jsonLength(value: unknown): number {
  return JSON.stringify(value)?.length ?? 0;
}
