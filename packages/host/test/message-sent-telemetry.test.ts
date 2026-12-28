import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import {
  createTelemetryClient,
  type TelemetryAdapter,
} from '@n8n-werk/telemetry';

import {createHost} from '../src/index.ts';
import {
  buildMessageSentEvent,
  resolveInputMethod,
  resolveMessageSource,
  resolveThreadType,
} from '../src/threads/message-telemetry.ts';
import {testEnv} from './host-env.ts';

function createRecorder() {
  const captured: Array<{event: string; properties: Record<string, unknown>}> =
    [];

  const adapter: TelemetryAdapter = {
    name: 'recorder',
    capture(event, properties) {
      captured.push({event, properties});
    },
    identify() {},
    reset() {},
    captureException() {},
    setSuperProperties() {},
    setEnabled() {},
    async flush() {},
    async shutdown() {},
  };

  const telemetry = createTelemetryClient({adapter, enabled: true});

  return {telemetry, captured};
}

describe('message-telemetry classification helpers', () => {
  it('classifies thread_type across standard, bot, board, and review threads', () => {
    assert.equal(resolveThreadType(undefined, false), 'standard');
    assert.equal(resolveThreadType({} as never, true), 'bot');
    assert.equal(
      resolveThreadType({reviewOf: 'parent-1'} as never, false),
      'review',
    );

    // Review threads in bot projects still resolve to 'review', not 'bot'
    assert.equal(
      resolveThreadType({reviewOf: 'parent-1'} as never, true),
      'review',
    );

    assert.equal(
      resolveThreadType(
        {board: {stageId: 'todo', status: 'working', updatedAt: 1}} as never,
        false,
      ),
      'board',
    );
  });

  it('classifies message source from explicit override, external mod, and MessageIntent', () => {
    assert.equal(resolveMessageSource({}), 'user');
    assert.equal(resolveMessageSource({explicit: 'cli'}), 'cli');
    assert.equal(resolveMessageSource({explicit: 'system'}), 'system');
    assert.equal(resolveMessageSource({external: {modId: 'slack'}}), 'mod');
    assert.equal(
      resolveMessageSource({intent: {kind: 'routine', routineId: 'r1'}}),
      'schedule',
    );

    assert.equal(
      resolveMessageSource({
        intent: {
          kind: 'trigger',
          triggerId: 't1',
          event: 'thread.finished',
          summary: 'done',
        },
      }),
      'trigger',
    );

    assert.equal(
      resolveMessageSource({
        intent: {kind: 'bot', fromId: 'b1', fromName: 'Bot', chain: ['b1']},
      }),
      'bot',
    );

    assert.equal(
      resolveMessageSource({
        intent: {
          kind: 'bot-reply',
          fromId: 'b1',
          fromName: 'Bot',
          chain: [],
        },
      }),
      'bot',
    );

    assert.equal(
      resolveMessageSource({
        intent: {kind: 'task', fromId: 'b1', fromName: 'Bot'},
      }),
      'bot',
    );

    assert.equal(
      resolveMessageSource({
        intent: {kind: 'thread', threadId: 'th1', title: 'Other'},
      }),
      'agent',
    );

    assert.equal(
      resolveMessageSource({
        intent: {kind: 'task-reply', threadId: 'th1', title: 'Other'},
      }),
      'agent',
    );

    assert.equal(
      resolveMessageSource({
        intent: {kind: 'board', stageId: 's1', stageName: 'Plan'},
      }),
      'board',
    );

    assert.equal(
      resolveMessageSource({intent: {kind: 'commit', paths: ['a.ts']}}),
      'user',
    );

    assert.equal(
      resolveMessageSource({intent: {kind: 'resolve', paths: ['a.ts']}}),
      'user',
    );

    assert.equal(resolveMessageSource({intent: {kind: 'resume'}}), 'user');
    assert.equal(
      resolveMessageSource({intent: {kind: 'resume'}, explicit: 'system'}),
      'system',
    );
  });

  it('classifies input_method for composer_typed, ui_action, cli, and automated', () => {
    assert.equal(
      resolveInputMethod({source: 'user', typed: true}),
      'composer_typed',
    );

    assert.equal(
      resolveInputMethod({source: 'user', edited: true}),
      'composer_typed',
    );

    assert.equal(
      resolveInputMethod({source: 'user', delivery: 'btw'}),
      'composer_typed',
    );

    assert.equal(resolveInputMethod({source: 'user'}), 'ui_action');
    assert.equal(resolveInputMethod({source: 'cli'}), 'cli');
    assert.equal(resolveInputMethod({source: 'bot'}), 'automated');
    assert.equal(resolveInputMethod({source: 'agent'}), 'automated');
    assert.equal(resolveInputMethod({source: 'schedule'}), 'automated');
    assert.equal(resolveInputMethod({source: 'trigger'}), 'automated');
    assert.equal(resolveInputMethod({source: 'board'}), 'automated');
    assert.equal(resolveInputMethod({source: 'mod'}), 'automated');
    assert.equal(resolveInputMethod({source: 'system'}), 'automated');
  });

  it('builds complete message_sent payloads', () => {
    const ev = buildMessageSentEvent({
      meta: {board: {stageId: 's1', status: 'working', updatedAt: 1}} as never,
      isBot: false,
      delivery: 'queue',
      intent: {kind: 'board', stageId: 's1', stageName: 'Plan'},
      isNewThread: true,
      hasAttachments: false,
    });

    assert.deepEqual(ev, {
      source: 'board',
      delivery: 'queue',
      input_method: 'automated',
      thread_type: 'board',
      intent_kind: 'board',
      is_new_thread: true,
      has_attachments: false,
    });
  });
});

describe('host message_sent & thread_created telemetry integration', () => {
  it('emits accurate message_sent across sendMessage, queueMessage, messageThread, startThread, bots, board, and project creation', async () => {
    const {telemetry, captured} = createRecorder();
    const base = mkdtempSync(join(tmpdir(), 'loop-msg-telemetry-'));
    const repo = join(base, 'repo');
    mkdirSync(repo);

    const host = await createHost({
      env: {
        ...testEnv(join(base, 'data')),
        telemetry,
      },
      loadCatalog: false,
    });

    // Stub runtime and startTurn so we can test all host message entry points without a real LLM connection.
    host.context.runtime = (() => ({})) as never;

    host.context.startTurn = async () => {};

    const eventsOf = (name: string) =>
      captured
        .filter(c => c.event === name)
        .map(({properties: {feature_flags: _ff, ...rest}}) => rest);

    try {
      const {store} = host.context;
      const project = store.createWorkspace({
        name: 'demo',
        sources: [{kind: 'folder', path: repo}],
      });

      host.context.activate(project.id, null);

      // 1. Composer-typed sendMessage creating a new standard thread
      await host.handlers.sendMessage({
        text: 'Hello from composer',
        attachments: [],
        typed: true,
      });

      const firstThreadId = store.activeThreadId!;
      assert.ok(firstThreadId);

      // 2. UI action sendMessage (intent: commit, not typed) on existing thread
      await host.handlers.sendMessage({
        text: 'Commit these changes',
        attachments: [],
        intent: {kind: 'commit', paths: ['README.md']},
      });

      // 3. queueMessage while thread is busy (simulate running via gitQueue hold or running stub)
      const origRunning = host.context.threads.running.bind(
        host.context.threads,
      );

      const origLiveSession = host.context.threads.liveSession.bind(
        host.context.threads,
      );

      host.context.threads.running = (id: string) =>
        id === firstThreadId ? true : origRunning(id);

      // Stub liveSession.steer returning true for the first steer, false for the fallback steer
      let allowSteer = true;
      host.context.threads.liveSession = (id: string) =>
        id === firstThreadId
          ? ({
              steer: () => allowSteer,
              cancel: async () => {},
            } as never)
          : origLiveSession(id);

      await host.handlers.queueMessage({
        text: 'Queued follow-up',
        attachments: [],
        mode: 'queue',
        typed: true,
      });

      await host.handlers.queueMessage({
        text: 'Steer now',
        attachments: [],
        mode: 'steer',
        typed: true,
      });

      // When liveSession rejects steer, queue falls back to interrupt and reports delivery: 'interrupt'
      allowSteer = false;
      await host.handlers.queueMessage({
        text: 'Failed steer falls back to interrupt',
        attachments: [],
        mode: 'steer',
        typed: true,
      });

      await host.handlers.queueMessage({
        text: 'Interrupt now',
        attachments: [],
        mode: 'interrupt',
      });

      host.context.threads.running = origRunning;
      host.context.threads.liveSession = origLiveSession;

      // 4. Direct messageThread (e.g. from bot edit page or workspace action, not typed)
      await host.handlers.messageThread(firstThreadId, {
        text: 'UI action message',
        attachments: [],
      });

      // 5. CLI startThread and CLI follow-up messageThread
      const cliThreadId = await host.handlers.startThread({
        workspaceId: project.id,
        text: 'Started from CLI',
        attachments: [],
      });

      await host.handlers.messageThread(cliThreadId, {
        text: 'CLI follow-up',
        attachments: [],
        source: 'cli',
      });

      // 6. Bot conversation: user message to bot has source='user', thread_type='bot'
      const bot = await host.handlers.saveBot(null, {
        name: 'Triage Bot',
        job: 'Triage issues',
        mcpServers: [],
        policy: 'ask',
        routines: [],
      });

      await host.handlers.messageThread(bot.threadId, {
        text: 'Hey bot',
        attachments: [],
        typed: true,
      });

      // 7. Mod external delivery to bot thread (async startTurn; flush microtasks)
      host.context.bots.deliver(bot.threadId, {
        text: 'Slack message',
        attachments: [],
        external: {modId: 'slack-bridge'},
      });

      // 7b. Rejected startTurn (e.g. lease held elsewhere) must NOT emit message_sent
      const origStartTurn = host.context.startTurn.bind(host.context);

      host.context.startTurn = async () => {
        throw new Error('Thread lease held by another device');
      };

      host.context.bots.deliver(bot.threadId, {
        text: 'Rejected message',
        attachments: [],
        external: {modId: 'slack-bridge'},
      });

      await new Promise(r => setImmediate(r));
      host.context.startTurn = origStartTurn;

      // 7c. Message held by Git queue reports delivery: 'queue' (not 'send')
      const origHolds = host.context.gitQueue.holds.bind(host.context.gitQueue);
      host.context.gitQueue.holds = (id: string) =>
        id === firstThreadId ? true : origHolds(id);

      await host.handlers.messageThread(firstThreadId, {
        text: 'Waiting for git',
        attachments: [],
        typed: true,
      });

      host.context.gitQueue.holds = origHolds;

      // 8. Board card creation
      await host.handlers.updateSettings({
        featureFlags: {board: true, projects: true},
      });

      await host.handlers.sendToBoard({
        workspaceId: project.id,
        title: 'Board card',
        prompt: 'Do the board task',
      });

      // 8b. Bot message to an idle thread via addBotMessage dispatches immediately and emits message_sent
      const idleThread = host.context.store.createThread(
        project.id,
        'Idle thread',
        host.context.settings.defaultModelId ?? undefined,
        undefined,
        undefined,
        {source: 'user'},
      );

      host.context.queue.addBotMessage(idleThread.id, {
        text: 'Bot update to idle thread',
        attachments: [],
        intent: {kind: 'task', fromId: bot.id, fromName: bot.name},
      });

      await new Promise(r => setImmediate(r));

      // 9. Named project creation creates pinned empty thread with source='system'
      await host.handlers.saveWorkspaceGroup(
        project.id,
        {
          id: 'group-backend',
          name: 'Backend',
          description: '',
          notes: '',
          worktreeIds: [],
          issueIds: [],
          linearProjectIds: [],
        },
        'create',
      );

      const msgs = eventsOf('message_sent');
      assert.deepEqual(msgs, [
        {
          source: 'user',
          delivery: 'send',
          input_method: 'composer_typed',
          thread_type: 'standard',
          intent_kind: 'none',
          is_new_thread: true,
          has_attachments: false,
        },
        {
          source: 'user',
          delivery: 'send',
          input_method: 'ui_action',
          thread_type: 'standard',
          intent_kind: 'commit',
          is_new_thread: false,
          has_attachments: false,
        },
        {
          source: 'user',
          delivery: 'queue',
          input_method: 'composer_typed',
          thread_type: 'standard',
          intent_kind: 'none',
          is_new_thread: false,
          has_attachments: false,
        },
        {
          source: 'user',
          delivery: 'steer',
          input_method: 'composer_typed',
          thread_type: 'standard',
          intent_kind: 'none',
          is_new_thread: false,
          has_attachments: false,
        },
        {
          source: 'user',
          delivery: 'interrupt',
          input_method: 'composer_typed',
          thread_type: 'standard',
          intent_kind: 'none',
          is_new_thread: false,
          has_attachments: false,
        },
        {
          source: 'user',
          delivery: 'interrupt',
          input_method: 'ui_action',
          thread_type: 'standard',
          intent_kind: 'none',
          is_new_thread: false,
          has_attachments: false,
        },
        {
          source: 'user',
          delivery: 'send',
          input_method: 'ui_action',
          thread_type: 'standard',
          intent_kind: 'none',
          is_new_thread: false,
          has_attachments: false,
        },
        {
          source: 'cli',
          delivery: 'send',
          input_method: 'cli',
          thread_type: 'standard',
          intent_kind: 'none',
          is_new_thread: true,
          has_attachments: false,
        },
        {
          source: 'cli',
          delivery: 'send',
          input_method: 'cli',
          thread_type: 'standard',
          intent_kind: 'none',
          is_new_thread: false,
          has_attachments: false,
        },
        {
          source: 'user',
          delivery: 'send',
          input_method: 'composer_typed',
          thread_type: 'bot',
          intent_kind: 'none',
          is_new_thread: false,
          has_attachments: false,
        },
        {
          source: 'mod',
          delivery: 'send',
          input_method: 'automated',
          thread_type: 'bot',
          intent_kind: 'none',
          is_new_thread: false,
          has_attachments: false,
        },
        {
          source: 'user',
          delivery: 'queue',
          input_method: 'composer_typed',
          thread_type: 'standard',
          intent_kind: 'none',
          is_new_thread: false,
          has_attachments: false,
        },
        {
          source: 'board',
          delivery: 'send',
          input_method: 'automated',
          thread_type: 'board',
          intent_kind: 'board',
          is_new_thread: true,
          has_attachments: false,
        },
        {
          source: 'bot',
          delivery: 'send',
          input_method: 'automated',
          thread_type: 'standard',
          intent_kind: 'task',
          is_new_thread: false,
          has_attachments: false,
        },
      ]);

      const threadSources = eventsOf('thread_created').map(p => p.source);
      assert.deepEqual(threadSources, [
        'user',
        'cli',
        'bot',
        'board',
        'user',
        'system',
      ]);
    } finally {
      await host.dispose(100);
      rmSync(base, {recursive: true, force: true});
    }
  });
});
