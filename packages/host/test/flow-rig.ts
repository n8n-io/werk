import assert from 'node:assert/strict';

import type {CoreEvent, MessageIntent, TurnStatus} from '@n8n-werk/protocol';
import {
  DEFAULT_BOARD_STAGES,
  type WorkspaceBoard,
} from '@n8n-werk/protocol/host-api/board';
import type {BotInput} from '@n8n-werk/protocol/host-api/bots';
import type {TriggerEvent} from '@n8n-werk/protocol/host-api/triggers';
import type {QueuedMessage} from '@n8n-werk/protocol/host-api/types';

import type {AppContext} from '../src/app-context.ts';
import {boardService} from '../src/board/board-service.ts';
import {boardToolProvider} from '../src/board/board-tool.ts';
import {Bots} from '../src/bots/bots.ts';
import {memoryStorage} from '../src/data/memory-storage.ts';
import type {InboxItem} from '../src/data/runs/thread-runs.ts';
import type {RunCheck} from '../src/flows/checks.ts';
import {Flows} from '../src/flows/flows.ts';
import type {Evaluate} from '../src/flows/shadow.ts';
import {localGit} from '../src/git/git-host.ts';
import {messageItem, messageOf} from '../src/threads/inbox-items.ts';
import {
  MessageQueue,
  type OutgoingMessage,
} from '../src/threads/message-queue.ts';
import {LoopTriggerSource} from '../src/triggers/loop-source.ts';

const tick = () => new Promise(resolve => setImmediate(resolve));

/** Lets everything a call set off finish: saves, triggers, and the turns they start. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 12; i++) await tick();
}

/** Waits for something that takes real time, such as git. */
export async function until(done: () => unknown, what = 'it'): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (done()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }

  assert.fail(`${what} never happened`);
}

export interface Turn {
  threadId: string;
  text: string;
  intent?: MessageIntent;
}

/**
 * A host with the real board, bots, triggers, message queue and flows, where the test plays the agents: it sees each
 * turn that starts and says what the agent does and how it ends. What's saved outlives `restart`, waiting messages
 * included.
 */
export class Rig {
  readonly storage = memoryStorage();
  readonly project: any;
  readonly threads = new Map<string, any>();
  readonly history = new Map<string, CoreEvent[]>();
  /** Every turn that started, in order. */
  readonly turns: Turn[] = [];
  readonly emitted: TriggerEvent[] = [];
  boardOn = true;
  /** Makes the next turns fail to start, as with a model that has no key. */
  startError: string | undefined;
  /** The app is gone: whatever is sent now never arrives. */
  dead = false;
  /** The checkout every thread works in; none, as in a project without git, unless the test sets it. */
  repo: string | undefined;
  /** The project folder Canvas uses (mounts[0]); defaults to `repo` when unset. */
  projectDir: string | undefined;
  /** The evaluator's model. */
  evaluate: Evaluate = () => assert.fail('the evaluator is off');
  /** Runs a stage's checks. They pass, unless the test says otherwise. */
  check: (command: string, signal: AbortSignal) => ReturnType<RunCheck> =
    async command => ({
      command,
      ok: true,
      exitCode: 0,
      ms: 1,
    });
  /** Every check that was started, in order. */
  readonly checked: string[] = [];
  readonly pushed: {name: string; value: unknown}[] = [];
  ctx!: AppContext;
  /** The next message is saved for its thread, and the app is gone before the turn starts. */
  dieBeforeStart = false;
  /** Threads whose turn stopped at a question for the user. */
  readonly asking = new Set<string>();
  /** When a thread wakes up by itself, as its own schedule says. */
  readonly wakes = new Map<string, number>();
  /** Turns a normal quit cut off: they wait for the user, where a crash's go on by themselves. */
  private readonly left = new Set<string>();
  private readonly inbox = new Map<string, InboxItem[]>();
  private readonly running = new Set<string>();
  private readonly status = new Map<string, TurnStatus>();
  private readonly timers: MessageQueue[] = [];
  private next = 1;

  private constructor(board: WorkspaceBoard) {
    this.project = {
      id: 'p1',
      name: 'Relay',
      sources: [],
      worktrees: [],
      createdAt: 1,
      board,
    };
  }

  static async open(opts: {flow?: boolean; board?: WorkspaceBoard} = {}) {
    const board = opts.board ?? {stages: [...DEFAULT_BOARD_STAGES]};
    const rig = new Rig({
      ...board,
      ...(opts.flow !== false && {flow: {enabled: true, version: 1}}),
    });

    await rig.boot();

    return rig;
  }

  /** Stops the app without warning and starts it again on what it had saved. */
  async restart(): Promise<void> {
    // The checks it ran are gone with it.
    this.ctx.flows.stop();
    this.running.clear();
    this.dead = false;
    await this.boot();
    await settle();
  }

  /** The user quits the app in the middle of the running turns, and opens it again later. */
  async quit(): Promise<void> {
    for (const id of this.running) this.left.add(id);
    await this.restart();
  }

  close(): void {
    for (const q of this.timers) q.dispose();
  }

  private async boot(): Promise<void> {
    const {threads, project} = this;

    const queue: MessageQueue = new MessageQueue({
      running: id => this.running.has(id),
      held: () => false,
      botHeld: id => threads.get(id)?.board?.botReview?.phase === 'waiting',
      start: (id, message) => this.begin(id, message),
      keep: async (id, message) => {
        if (!this.dead)
          this.put(id, {
            messageId: message.id,
            body: {queued: message},
            held: true,
          });
      },
      drop: async (id, messageId) => {
        if (!this.dead) this.take(id, messageId);
      },
      steer: async () => {},
      unsteer: async () => false,
      cancel: () => {},
      onChanged: () => {},
    });

    this.timers.push(queue);

    const store = {
      get projects() {
        return [project];
      },
      get threads() {
        return [...threads.values()];
      },
      workspace: (id: string) => (id === project.id ? project : undefined),
      mounts: () => {
        const dir = this.projectDir ?? this.repo;

        return dir ? [{name: 'app', path: dir}] : [];
      },
      runs: {inbox: async (id: string) => this.inbox.get(id) ?? []},
      thread: (id: string) => threads.get(id),
      createThread: (
        workspaceId: string,
        title: string,
        modelId: string,
        worktreeId: string | undefined,
        placement: string,
        extra: any,
      ) => {
        const t = {
          id: `t${this.next++}`,
          workspaceId,
          title,
          modelId,
          worktreeId: worktreeId ?? null,
          placement,
          ...(extra?.board && {board: extra.board}),
        };

        threads.set(t.id, t);

        return t;
      },
      updateThread: (id: string, patch: object) =>
        Object.assign(threads.get(id) ?? {}, patch),
      // Kept as saved: nobody holds on to the object it was given.
      setThreadBoard: (id: string, board: unknown) => {
        const t = threads.get(id);
        if (!t) return;
        if (board) t.board = structuredClone(board);
        else delete t.board;
      },
      updateBoard: (_id: string, board: unknown) => {
        if (board) project.board = structuredClone(board);
        else delete project.board;
      },
      markWorktreeBoardManaged: () => {},
      setThreadsWorktree: () => {},
      addWorktree: () => {},
    };

    const model = {id: 'model-1', name: 'Model', contextWindow: 128_000};
    const events = (id: string) => this.history.get(id) ?? [];

    const bots = await Bots.open({
      documents: this.storage.documents,
      makePlace: ({name}) => {
        const threadId = `b${this.next++}`;
        const workspaceId = `bp-${threadId}`;
        threads.set(threadId, {id: threadId, workspaceId, title: name});

        return {workspaceId, threadId};
      },
      syncPlace: () => {},
      removePlace: () => {},
      busy: id => this.running.has(id),
      send: () => assert.fail('triggers post, never send'),
      post: (id, message) => queue.add(id, message),
      events,
      queued: id => queue.list(id),
      thread: id => threads.get(id),
      changed: () => {},
    });

    const loopEvents = new LoopTriggerSource({
      thread: id => threads.get(id),
      workspaceName: () => project.name,
      stageName: (_p, id) =>
        project.board?.stages.find((s: {id: string}) => s.id === id)?.name,
      ofBot: id => Boolean(bots.ofThread(id)),
      events,
    });

    loopEvents.start(event => {
      this.emitted.push(event);
      void bots.onTrigger(event);
    });

    const ctx = {
      store,
      storage: this.storage,
      settings: {
        models: [model],
        policy: 'ask',
        worktreeCopy: [],
        modelFor: () => model,
        model: () => model,
        featureFlag: (id: string) => id === 'board' && this.boardOn,
        secretValues: () => ['a-saved-credential'],
      },
      events: {
        push: (name: string, value: unknown) => this.pushed.push({name, value}),
      },
      threadRepos: async () =>
        this.repo
          ? [{key: 'app', remote: null, dir: this.repo, host: localGit}]
          : [],
      effectivePlacement: (p: string) => p ?? 'local',
      placements: () => ['local'],
      broadcastWorkspace: () => {},
      isStartingTurn: () => false,
      stop: (id: string) => void this.finish(id, 'cancelled'),
      loopEvents,
      queue,
      bots,
      threadRoutines: {
        list: (id: string) => {
          const at = this.wakes.get(id);

          return at ? [{id: 'wake', enabled: true, nextRunAt: at}] : [];
        },
      },
      threads: {
        busy: (id: string) => this.running.has(id) || this.asking.has(id),
        status: (id: string) =>
          this.asking.has(id)
            ? 'waiting'
            : this.running.has(id)
              ? 'running'
              : 'idle',
        lastTurnStatus: (id: string) => this.status.get(id),
        cachedEvents: events,
        events: async (id: string) => events(id),
        running: (id: string) => this.running.has(id),
        invalidate: () => {},
      },
      gitLocks: {
        exclusive: async (_k: string, _i: unknown, fn: () => unknown) => fn(),
      },
      git: {},
      env: {worktreesDir: '/tmp'},
      telemetry: {track: () => {}},
    } as unknown as AppContext;

    this.ctx = ctx;
    (ctx as {flows: Flows}).flows = await Flows.open(
      ctx,
      'host-1',
      (...args) => this.evaluate(...args),
      (_ctx, _item, command, {signal}) => {
        this.checked.push(command);

        return this.check(command, signal);
      },
    );

    // The order the app starts in: queued messages are back, flows pick up, then what was cut off or waits goes on.
    for (const [id, items] of this.inbox)
      queue.restore(
        id,
        items.flatMap(i =>
          i.held ? [(i.body as {queued: QueuedMessage}).queued] : [],
        ),
      );

    await ctx.flows.start();

    // A turn that was cut off has no end yet, and goes on, unless it was the user who quit.
    for (const [id, events] of this.history)
      if (
        events.findLast(
          e => e.type === 'turn.started' || e.type === 'turn.finished',
        )?.type === 'turn.started'
      ) {
        if (this.left.has(id)) this.threads.get(id).interrupted = true;
        else this.running.add(id);
      }

    for (const [id, items] of this.inbox)
      for (const item of items.filter(i => !i.held))
        // One that finds a turn running is read by that turn; either way the agent gets it.
        await this.begin(id, {...messageOf(item)!, id: item.messageId});

    await ctx.flows.pickUpReviews();

    for (const id of queue.threadIds())
      if (
        !this.left.has(id) &&
        (this.status.get(id) ?? 'completed') === 'completed'
      )
        queue.resume(id);

    this.left.clear();
  }

  private put(threadId: string, item: InboxItem): void {
    this.take(threadId, item.messageId);
    this.inbox.set(threadId, [...(this.inbox.get(threadId) ?? []), item]);
  }

  private take(threadId: string, messageId: string): void {
    const items = this.inbox.get(threadId) ?? [];
    this.inbox.set(
      threadId,
      items.filter(i => i.messageId !== messageId),
    );
  }

  private async begin(
    threadId: string,
    message: OutgoingMessage,
  ): Promise<void> {
    if (this.dead) return;

    if (this.startError) {
      void this.ctx.flows.undelivered(
        threadId,
        message.intent,
        this.startError,
      );

      throw new Error(this.startError);
    }

    const id = message.id ?? `m${this.next++}`;
    this.put(threadId, messageItem({...message, id}));

    if (this.dieBeforeStart) {
      this.dieBeforeStart = false;
      this.dead = true;

      return;
    }

    this.take(threadId, id);
    const {text, intent} = message;
    this.running.add(threadId);
    this.left.delete(threadId);
    this.wakes.delete(threadId);
    delete this.threads.get(threadId)?.interrupted;
    this.turns.push({threadId, text, ...(intent && {intent})});
    this.log(threadId, {type: 'turn.started', text, ...(intent && {intent})});
  }

  private log(threadId: string, event: object): void {
    const list = this.history.get(threadId) ?? [];
    list.push({
      sessionId: threadId,
      seq: list.length,
      ...event,
    } as unknown as CoreEvent);

    this.history.set(threadId, list);
  }

  /** A turn ends and is saved, and the app is gone before anything else happens. */
  finishAndDie(threadId: string): void {
    this.log(threadId, {type: 'turn.finished', status: 'completed', usage: {}});
    this.dead = true;
  }

  /** Ends the turn running in a thread, in the order the app does it. */
  async finish(threadId: string, status: TurnStatus = 'completed') {
    assert.ok(this.running.has(threadId), `${threadId} isn't running`);
    this.log(threadId, {type: 'turn.finished', status, usage: {}});
    this.status.set(threadId, status);
    this.asking.delete(threadId);
    void boardService(this.ctx).onTurnFinished(threadId);
    const flows = this.ctx.flows.onTurnFinished(threadId);
    // The session stops right after it reported the end; what waits in the queue goes out after that.
    this.running.delete(threadId);
    await flows;
    const next = this.ctx.queue.list(threadId).find(m => !m.botQueue);
    if (next && status === 'completed') this.ctx.queue.resume(threadId);
    await settle();
  }

  /** A stage bot gives its answer, and its turn ends. */
  async review(
    bot: {threadId: string},
    threadId: string,
    verdict: 'pass' | 'changes' | 'unable' = 'pass',
    feedback?: string,
  ): Promise<void> {
    const res = await this.tool(bot.threadId, {
      action: 'review',
      thread_id: threadId,
      verdict,
      ...(feedback && {feedback}),
    });

    assert.ok(res.ok, res.output);
    await this.finish(bot.threadId);
  }

  /** What the board says a card is doing. */
  now(threadId: string) {
    return this.ctx.flows.standing(threadId);
  }

  say(threadId: string, text: string): void {
    this.ctx.queue.add(threadId, {text, attachments: []});
  }

  isRunning(threadId: string): boolean {
    return this.running.has(threadId);
  }

  /** The agent in a thread calls werk_board. It hands in something to approve, unless the test says what. */
  async tool(
    threadId: string,
    call: Record<string, unknown>,
  ): Promise<{ok: boolean; output: string}> {
    const input =
      call.action === 'move' ? {for_approval: 'The work.', ...call} : call;

    const provider = boardToolProvider(this.ctx, threadId);
    const res = await (provider.tools!.werk_board as any).run(input, {
      toolCallId: 'call',
      emit: () => {},
      approved: {
        kind: 'app',
        proposal: {domain: 'board', action: input.action, title: 'card'},
      },
    });

    await settle();

    return res;
  }

  addReviewer(name: string, stage: string) {
    const input: BotInput = {
      name,
      job: 'Review.',
      mcpServers: [],
      policy: 'ask',
      routines: [],
      triggers: [
        {
          when: {
            source: 'loop',
            event: 'board.stage.finished',
            match: {workspace: ['p1'], stage: [stage]},
          },
          prompt: 'Review this card.',
          enabled: true,
        },
      ],
    };

    return this.ctx.bots.save(null, input);
  }

  /** A bot messages the card, as werk_threads does for bots. */
  feedback(
    bot: {id: string; name: string; threadId: string},
    threadId: string,
    text: string,
  ): void {
    this.ctx.queue.addBotMessage(threadId, {
      text,
      attachments: [],
      intent: {
        kind: 'task',
        fromId: bot.id,
        fromName: bot.name,
        ...this.ctx.flows.reviewing(bot.threadId, threadId),
      },
    });
  }

  async card(title = 'Fix export', prompt?: string): Promise<string> {
    const sent = await boardService(this.ctx).sendToBoard({
      workspaceId: 'p1',
      title,
      ...(prompt && {prompt}),
    });

    await settle();

    return sent.threadId;
  }

  board(threadId: string) {
    return this.threads.get(threadId)?.board;
  }

  item(threadId: string) {
    const item = this.ctx.flows.itemOf(threadId);
    assert.ok(item, `${threadId} has no item`);

    return item;
  }

  record(threadId: string) {
    return this.ctx.flows.record(this.item(threadId).id)!;
  }

  /** The turns a thread's agent got. */
  turnsOf(threadId: string): Turn[] {
    return this.turns.filter(t => t.threadId === threadId);
  }

  /** Answers the card's question the way the board does. */
  async decide(
    threadId: string,
    choiceId: string,
    opts: {commandId?: string; revision?: number; reason?: string} = {},
  ) {
    const item = this.item(threadId);
    const res = await this.ctx.flows.decide({
      itemId: item.id,
      requestId: item.request?.id ?? 'none',
      expectedRevision: opts.revision ?? item.revision,
      choiceId,
      ...(opts.reason && {reason: opts.reason}),
      commandId: opts.commandId ?? `cmd-${Math.random()}`,
    });

    await settle();

    return res;
  }

  /** The user takes a card over, and later says where it goes on from what they did. */
  async takeOver(threadId: string): Promise<void> {
    await this.ctx.flows.takeOver({itemId: this.item(threadId).id});
    await settle();
  }

  async handBack(threadId: string, toStageId: string | null, reason?: string) {
    const item = this.item(threadId);
    const res = await this.ctx.flows.handBack({
      itemId: item.id,
      expectedRevision: item.revision,
      toStageId,
      ...(reason && {reason}),
      commandId: `cmd-${Math.random()}`,
    });

    await settle();

    return res;
  }

  async move(threadId: string, toStageId: string, reason?: string) {
    const item = this.item(threadId);
    const res = await this.ctx.flows.move({
      itemId: item.id,
      expectedRevision: item.revision,
      toStageId,
      ...(reason && {reason}),
      commandId: `cmd-${Math.random()}`,
    });

    await settle();

    return res;
  }

  /** Takes a card with no reviewers to the question at Proof. */
  async toGate(threadId: string): Promise<void> {
    for (const stage of ['build', 'proof', 'prepare-pr']) {
      const res = await this.tool(threadId, {action: 'move'});
      assert.ok(res.ok, `${stage}: ${res.output}`);
      await this.finish(threadId);
    }

    assert.equal(this.board(threadId).status, 'waiting');
  }
}
