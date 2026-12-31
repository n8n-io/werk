import {fitResult} from './voice-fit';
import type {VoiceModPlace, VoiceMods} from './voice-mods';
import {evalIsolatedVoiceScript} from './voice-script-interpreter';
import type {VoiceSettings} from './voice-settings';
import type {
  VoiceAppBridge,
  VoiceApprovalPolicy,
  VoiceBotChanges,
  VoiceInputModePreference,
  VoiceNetworkAccess,
  VoicePanelTab,
  VoiceRecords,
  VoiceSettingsTab,
  VoiceThemePreference,
  VoiceToolResult,
  VoiceUiAction,
  VoiceView,
} from './voice-types';

const DEFAULT_SCRIPT_TIMEOUT_MS = 10_000;
/** A little under what a turn passes on to the model, counting everything around the result. */
const MAX_ANSWER_CHARS = 5800;
const MIN_RESULT_CHARS = 1500;

const NAVIGATION_TOOLS = new Set([
  'switch_thread',
  'switch_project',
  'new_thread',
  'open_bot',
  'navigate_view',
]);

type ToolExecutor = (
  name: string,
  args: Record<string, unknown>,
  bridge: VoiceAppBridge,
) => Promise<VoiceToolResult>;

function sanitizeResult(value: unknown, max: number): unknown {
  if (value === undefined) return {ok: true};

  try {
    const text = JSON.stringify(value);

    if (typeof text !== 'string') return {ok: true};

    if (text.length <= max) {
      return JSON.parse(text) as unknown;
    }

    const cut = {
      ok: true,
      truncated: true,
      hint: 'Too long to show whole. To see all of it, return only the fields you need.',
    };

    return {
      ...cut,
      preview: fitResult(JSON.parse(text), max - JSON.stringify(cut).length),
    };
  } catch {
    return {
      ok: true,
      value: String(value).slice(0, max),
    };
  }
}

function summarizeSubActions(
  title: string,
  subActions: Array<{tool: string; summary: string; ok: boolean}>,
): string {
  if (subActions.length === 0) return title || 'Ran app script';
  if (subActions.length === 1) return subActions[0]?.summary ?? title;

  const okCount = subActions.filter(a => a.ok).length;

  return title
    ? `${title} (${okCount}/${subActions.length} steps)`
    : `Ran ${subActions.length} app actions`;
}

/** The same functions, each asking first whether it may still run. */
function guarded<T extends object>(api: T, proceed: () => void): T {
  return Object.fromEntries(
    Object.entries(api).map(([name, part]: [string, unknown]) => {
      if (typeof part === 'function') {
        return [
          name,
          (...args: unknown[]) => {
            proceed();

            return (part as (...a: unknown[]) => unknown)(...args);
          },
        ];
      }

      return [
        name,
        part && typeof part === 'object' ? guarded(part, proceed) : part,
      ];
    }),
  ) as T;
}

export interface RunVoiceAppScriptOptions {
  title?: string;
  code: string;
  bridge: VoiceAppBridge;
  executeTool: ToolExecutor;
  timeoutMs?: number;
}

export async function runVoiceAppScript(
  opts: RunVoiceAppScriptOptions,
): Promise<VoiceToolResult> {
  const title = (opts.title ?? '').trim() || 'App script';
  const rawCode = opts.code.trim();

  if (!rawCode) {
    return {
      ok: false,
      summary: 'Missing script code',
      detail: 'Provide JavaScript code using the `app` API.',
    };
  }

  const subActions: Array<{tool: string; summary: string; ok: boolean}> = [];
  let navigated = false;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;

  let timedOut = () => {};

  let ended = false;
  const stopped = () => opts.bridge.sessionActive?.() === false;

  /** A script can't be interrupted in the middle of an action, but it gets no further one. */
  const proceed = () => {
    if (stopped()) throw new Error('Stopped');
    if (ended) throw new Error('The script is over');
  };

  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const startTimer = () => {
    stopTimer();
    if (!ended) timer = setTimeout(() => timedOut(), timeoutMs);
  };

  const unwrapToolResult = (
    res: VoiceToolResult,
  ): VoiceToolResult & Record<string, unknown> => {
    if (
      res.ok &&
      res.data &&
      typeof res.data === 'object' &&
      !Array.isArray(res.data)
    ) {
      const out: Record<string, unknown> = {
        ok: res.ok,
        summary: res.summary,
        ...(res.detail !== undefined ? {detail: res.detail} : {}),
        data: res.data,
      };

      for (const [key, value] of Object.entries(res.data)) {
        if (!(key in out)) {
          Object.defineProperty(out, key, {
            value,
            enumerable: false,
            configurable: true,
            writable: true,
          });
        }
      }

      return out as VoiceToolResult & Record<string, unknown>;
    }

    return res as VoiceToolResult & Record<string, unknown>;
  };

  const callTool = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<VoiceToolResult & Record<string, unknown>> => {
    const res = await opts.executeTool(name, args, opts.bridge);
    subActions.push({tool: name, summary: res.summary, ok: res.ok});

    if (res.ok && NAVIGATION_TOOLS.has(name)) {
      navigated = true;

      if (opts.bridge.waitForSync) {
        await opts.bridge.waitForSync();
      } else {
        await new Promise<void>(resolve => {
          setTimeout(resolve, 0);
        });
      }
    }

    return unwrapToolResult(res);
  };

  const openTaskId = () => opts.bridge.getSnapshot().openTaskId;

  const work = async (
    tool: string,
    act: () => Promise<VoiceToolResult>,
  ): Promise<VoiceToolResult & Record<string, unknown>> => {
    // The host has its own limits, and some of its work takes longer than a script may.
    stopTimer();

    const res = await act().catch((err: unknown): VoiceToolResult => ({
      ok: false,
      summary: err instanceof Error ? err.message : 'It was not saved',
    }));

    startTimer();

    subActions.push({tool, summary: res.summary, ok: res.ok});

    return unwrapToolResult(res);
  };

  const record = (
    tool: string,
    act: (
      records: VoiceRecords,
      settings: VoiceSettings,
    ) => Promise<VoiceToolResult>,
  ) =>
    work(tool, async () => {
      const {records, settings} = opts.bridge;

      return records && settings
        ? act(records, settings)
        : {ok: false, summary: 'Not available here'};
    });

  const withMods = (
    tool: string,
    act: (
      mods: VoiceMods,
      place: () => VoiceModPlace,
    ) => Promise<VoiceToolResult>,
  ) =>
    work(tool, async () => {
      const {mods, modPlace} = opts.bridge;

      return mods && modPlace
        ? act(mods, () => opts.bridge.modPlace?.() ?? modPlace())
        : {
            ok: false,
            summary: 'Mods are switched off',
            detail: 'The user turns them on in Settings, under Feature flags.',
          };
    });

  const asking = (confirmed: unknown) => ({
    turn: opts.bridge.spokenTurn?.() ?? 0,
    confirmed: confirmed === true,
  });

  const app = {
    tool: (name: string, input: Record<string, unknown>, confirmed?: boolean) =>
      record(name, r =>
        r.appTool({
          tool: name,
          input,
          threadId: opts.bridge.getSnapshot().activeThreadId,
          ask: asking(confirmed),
        }),
      ),
    state: () => {
      const s = opts.bridge.getSnapshot();

      return {
        activeWorkspaceId: s.activeWorkspaceId,
        activeProjectName: s.activeProjectName,
        activeThreadId: s.activeThreadId,
        activeThreadTitle: s.activeThreadTitle,
        activeThreadRunning: s.activeThreadRunning,
        activeView: s.activeView,
        activeViewDetail: s.activeViewDetail ?? null,
        activeTab: s.activeTab ?? null,
        visibleTabs: s.visibleTabs ?? [],
        openTabs: s.openTabs ?? [],
        composerState: s.composerState ?? null,
        activeSelection: s.activeSelection ?? null,
        sidebarOpen: s.sidebarOpen,
        panelOpen: s.panelOpen,
        panelTab: s.panelTab,
        changesCount: s.changesCount ?? 0,
        modelId: s.modelId,
        modelName: s.modelName,
        effort: s.effort,
        policy: s.policy ?? null,
        network: s.network ?? null,
        availableSettingsTabs: s.availableSettingsTabs ?? [],
        pendingApproval: s.pendingApproval,
        recentVoiceTurns: s.recentVoiceTurns ?? [],
        projects: s.projects,
        threads: s.threads,
        bots: s.bots,
        models: s.models,
      };
    },
    view: {
      read: async () => {
        if (opts.bridge.readCurrentView) {
          const res = await opts.bridge.readCurrentView();
          subActions.push({
            tool: 'read_current_view',
            summary: res.summary,
            ok: res.ok,
          });

          return unwrapToolResult(res);
        }

        return callTool('read_active_tab', {});
      },
      navigate: (
        view: VoiceView,
        navOpts?: {
          settingsTab?: VoiceSettingsTab;
          provider?: string;
          section?: string;
          project?: string;
        },
      ) =>
        callTool('navigate_view', {
          view,
          ...(navOpts?.settingsTab ? {settings_tab: navOpts.settingsTab} : {}),
          ...(navOpts?.provider ? {provider: navOpts.provider} : {}),
          ...(navOpts?.section ? {section: navOpts.section} : {}),
          ...(navOpts?.project ? {project: navOpts.project} : {}),
        }),
      closeOverlay: () => callTool('control_ui', {action: 'close_overlay'}),
    },
    threads: {
      list: () => opts.bridge.getSnapshot().threads,
      search: async (
        query?: string,
        status?: 'running' | 'waiting' | 'unread' | 'failed',
      ) => {
        const res = await callTool('search_threads', {
          ...(query ? {query} : {}),
          ...(status ? {status} : {}),
        });

        const found = (res.data as {matches?: unknown[]} | undefined)?.matches;

        return Array.isArray(found) ? found : [];
      },
      switch: (
        threadOrOpts:
          | string
          | {
              thread?: string;
              threadId?: string;
              query?: string;
              waiting?: boolean;
              unread?: boolean;
              failed?: boolean;
              direction?: 'next' | 'previous';
            },
      ) => {
        if (typeof threadOrOpts === 'string') {
          const exact = opts.bridge
            .getSnapshot()
            .threads.some(t => t.id === threadOrOpts);

          return callTool(
            'switch_thread',
            exact ? {thread_id: threadOrOpts} : {query: threadOrOpts},
          );
        }

        const q = threadOrOpts.query ?? threadOrOpts.thread;
        const tid = threadOrOpts.threadId;

        return callTool('switch_thread', {
          ...(tid ? {thread_id: tid} : {}),
          ...(q ? {query: q} : {}),
          ...(threadOrOpts.waiting ? {waiting: true} : {}),
          ...(threadOrOpts.unread ? {unread: true} : {}),
          ...(threadOrOpts.failed ? {failed: true} : {}),
          ...(threadOrOpts.direction
            ? {direction: threadOrOpts.direction}
            : {}),
        });
      },
      read: (
        threadOrOpts?:
          | string
          | {thread?: string; threadId?: string; limit?: number},
      ) => {
        if (typeof threadOrOpts === 'string') {
          return callTool('read_thread', {thread_id: threadOrOpts});
        }

        const tid = threadOrOpts?.threadId ?? threadOrOpts?.thread;

        return callTool('read_thread', {
          ...(tid ? {thread_id: tid} : {}),
          ...(threadOrOpts?.limit ? {limit: threadOrOpts.limit} : {}),
        });
      },
      create: (createOpts?: {
        project?: string;
        freshWorktree?: boolean;
        prompt?: string;
      }) =>
        callTool('new_thread', {
          ...(createOpts?.project ? {project: createOpts.project} : {}),
          ...(createOpts?.freshWorktree ? {fresh_worktree: true} : {}),
          ...(createOpts?.prompt ? {prompt: createOpts.prompt} : {}),
        }),
      send: (
        text: string,
        sendOpts?: {
          thread?: string;
          mode?: 'steer' | 'queue';
          includeDraft?: boolean;
          includePendingComments?: boolean;
        },
      ) =>
        callTool('send_message', {
          text,
          ...(sendOpts?.thread ? {thread: sendOpts.thread} : {}),
          ...(sendOpts?.mode ? {mode: sendOpts.mode} : {}),
          ...(sendOpts?.includeDraft ? {include_draft: true} : {}),
          ...(sendOpts?.includePendingComments
            ? {include_pending_comments: true}
            : {}),
        }),
      stop: (thread?: string) => callTool('stop_turn', thread ? {thread} : {}),
      rename: (titleArg: string, thread?: string) =>
        callTool('manage_thread', {
          action: 'rename',
          title: titleArg,
          ...(thread ? {thread} : {}),
        }),
      archive: (thread?: string) =>
        callTool('manage_thread', {
          action: 'archive',
          ...(thread ? {thread} : {}),
        }),
      unarchive: (thread: string) =>
        callTool('manage_thread', {action: 'unarchive', thread}),
      delete: (thread?: string, confirmed = false) =>
        callTool('manage_thread', {
          action: 'delete',
          ...(thread ? {thread} : {}),
          confirmed,
        }),
      fork: (thread?: string) =>
        callTool('manage_thread', {
          action: 'fork',
          ...(thread ? {thread} : {}),
        }),
      export: (thread?: string) =>
        callTool('manage_thread', {
          action: 'export',
          ...(thread ? {thread} : {}),
        }),
      import: () => callTool('manage_thread', {action: 'import'}),
      pin: (thread?: string, pinned = true) =>
        callTool('manage_thread', {
          action: pinned ? 'pin' : 'unpin',
          ...(thread ? {thread} : {}),
        }),
    },
    terminal: {
      open: () => callTool('control_ui', {action: 'open_terminal'}),
      run: (
        command: string,
        termOpts?: {submit?: boolean; tab?: string; newTab?: boolean},
      ) =>
        callTool('run_terminal_command', {
          command,
          ...(termOpts?.submit !== undefined ? {submit: termOpts.submit} : {}),
          ...(termOpts?.tab ? {tab: termOpts.tab} : {}),
          ...(termOpts?.newTab ? {new_tab: true} : {}),
        }),
      read: (tab?: string) =>
        callTool('read_active_tab', {tab: tab ?? 'terminal'}),
    },
    composer: {
      get: () => opts.bridge.getSnapshot().composerState ?? null,
      setDraft: async (text: string) => {
        if (!opts.bridge.setComposerDraft) {
          return {
            ok: false,
            summary: 'Composer draft control is unavailable',
          };
        }

        const res = (await opts.bridge.setComposerDraft({
          text,
          mode: 'replace',
        })) ?? {ok: true, summary: 'Updated composer draft'};

        subActions.push({
          tool: 'composer.setDraft',
          summary: res.summary,
          ok: res.ok,
        });

        return res;
      },
      appendDraft: async (text: string) => {
        if (!opts.bridge.setComposerDraft) {
          return {
            ok: false,
            summary: 'Composer draft control is unavailable',
          };
        }

        const res = (await opts.bridge.setComposerDraft({
          text,
          mode: 'append',
        })) ?? {ok: true, summary: 'Appended to composer draft'};

        subActions.push({
          tool: 'composer.appendDraft',
          summary: res.summary,
          ok: res.ok,
        });

        return res;
      },
      clearDraft: async () => {
        if (!opts.bridge.setComposerDraft) {
          return {
            ok: false,
            summary: 'Composer draft control is unavailable',
          };
        }

        const res = (await opts.bridge.setComposerDraft({
          text: '',
          mode: 'clear',
        })) ?? {ok: true, summary: 'Cleared composer draft'};

        subActions.push({
          tool: 'composer.clearDraft',
          summary: res.summary,
          ok: res.ok,
        });

        return res;
      },
    },
    approval: {
      respond: (
        decision: boolean | 'approve' | 'deny',
        respOpts?: {note?: string; remember?: boolean},
      ) =>
        callTool('respond_to_approval', {
          approved:
            typeof decision === 'boolean' ? decision : decision === 'approve',
          ...(respOpts?.note ? {note: respOpts.note} : {}),
          ...(respOpts?.remember ? {remember: true} : {}),
        }),
      answerQuestion: (
        answers?: unknown[],
        ansOpts?: {skip?: boolean; skipped?: boolean},
      ) =>
        callTool('answer_question', {
          ...(answers ? {answers} : {}),
          ...(ansOpts?.skip || ansOpts?.skipped ? {skip: true} : {}),
        }),
    },
    ui: {
      navigate: (
        view: VoiceView,
        navOpts?: {
          settingsTab?: VoiceSettingsTab;
          provider?: string;
          section?: string;
          project?: string;
        },
      ) =>
        callTool('navigate_view', {
          view,
          ...(navOpts?.settingsTab ? {settings_tab: navOpts.settingsTab} : {}),
          ...(navOpts?.provider ? {provider: navOpts.provider} : {}),
          ...(navOpts?.section ? {section: navOpts.section} : {}),
          ...(navOpts?.project ? {project: navOpts.project} : {}),
        }),
      control: (
        action: VoiceUiAction,
        ctrlOpts?: {
          url?: string;
          path?: string;
          tab?: string;
          panelTab?: VoicePanelTab;
        },
      ) =>
        callTool('control_ui', {
          action,
          ...(ctrlOpts?.url ? {url: ctrlOpts.url} : {}),
          ...(ctrlOpts?.path ? {path: ctrlOpts.path} : {}),
          ...(ctrlOpts?.tab ? {tab: ctrlOpts.tab} : {}),
          ...(ctrlOpts?.panelTab ? {panel_tab: ctrlOpts.panelTab} : {}),
        }),
      readTab: (tab?: string) => callTool('read_active_tab', tab ? {tab} : {}),
      openBot: (bot: string, message?: string) =>
        callTool('open_bot', {bot, ...(message ? {message} : {})}),
      switchProject: (project: string) => callTool('switch_project', {project}),
    },
    tasks: {
      add: (task: {title: string; day?: string; notes?: string}) =>
        record('tasks.add', r => r.addTask(task)),
      complete: (title: string, done = true) =>
        record('tasks.complete', r =>
          r.completeTask(title, done, openTaskId()),
        ),
      update: (
        title: string,
        changes: Parameters<VoiceRecords['updateTask']>[1],
      ) =>
        record('tasks.update', r => r.updateTask(title, changes, openTaskId())),
      delete: (title: string, confirmed?: boolean) =>
        record('tasks.delete', r =>
          r.deleteTask(title, asking(confirmed), openTaskId()),
        ),
      restore: (title: string) =>
        record('tasks.restore', r => r.restoreTask(title, openTaskId())),
      list: () => record('tasks.list', r => r.listTasks()),
    },
    undo: () => record('undo', r => r.undo()),
    memory: {
      remember: (text: string) =>
        record('memory.remember', r => r.remember(text)),
      forget: (about: string, confirmed?: boolean) =>
        record('memory.forget', r => r.forget(about, asking(confirmed))),
      list: () => record('memory.list', r => r.listMemories()),
    },
    bots: {
      list: () => record('bots.list', r => r.listBots()),
      get: (name: string) => record('bots.get', r => r.getBot(name)),
      create: (
        bot: Parameters<VoiceRecords['createBot']>[0],
        confirmed?: boolean,
      ) => record('bots.create', r => r.createBot(bot, asking(confirmed))),
      update: (name: string, changes: VoiceBotChanges, confirmed?: boolean) =>
        record('bots.update', r =>
          r.updateBot(name, changes, asking(confirmed)),
        ),
      delete: (name: string) => record('bots.delete', r => r.deleteBot(name)),
    },
    mods: {
      list: () => withMods('mods.list', (m, place) => m.list(place)),
      open: async (name: string) => {
        const res = await withMods('mods.open', (m, place) =>
          m.open(name, place),
        );

        navigated ||= res.ok;

        return res;
      },
      turn: (name: string, on: boolean, confirmed?: boolean) =>
        withMods('mods.turn', (m, place) =>
          m.turn(name, on, place, asking(confirmed)),
        ),
      set: (
        name: string,
        values: Record<string, unknown>,
        confirmed?: boolean,
      ) =>
        withMods('mods.set', (m, place) =>
          m.set(name, values, place, asking(confirmed)),
        ),
      run: (
        name: string,
        action: string,
        input?: Record<string, unknown>,
        confirmed?: boolean,
      ) =>
        withMods('mods.run', (m, place) =>
          m.run(name, action, input, place, asking(confirmed)),
        ),
      reload: () => withMods('mods.reload', m => m.reload()),
    },
    worktrees: {
      create: (project?: string) =>
        callTool('new_worktree', project ? {project} : {}),
      manage: (project?: string) =>
        callTool('manage_worktrees', project ? {project} : {}),
    },
    settings: {
      setModel: (modelOpts: {
        model?: string;
        effort?: string;
        subagentModel?: string;
        subagentEffort?: string;
      }) =>
        callTool('set_model', {
          ...(modelOpts.model ? {model: modelOpts.model} : {}),
          ...(modelOpts.effort ? {effort: modelOpts.effort} : {}),
          ...(modelOpts.subagentModel
            ? {subagent_model: modelOpts.subagentModel}
            : {}),
          ...(modelOpts.subagentEffort
            ? {subagent_effort: modelOpts.subagentEffort}
            : {}),
        }),
      update: (updOpts: {
        policy?: VoiceApprovalPolicy;
        network?: VoiceNetworkAccess;
        theme?: VoiceThemePreference;
        voiceInputMode?: VoiceInputModePreference;
        voiceSpokenReplies?: boolean;
        featureFlag?: {id: string; enabled: boolean};
        confirmed?: boolean;
      }) => callTool('update_settings', updOpts),
      get: (name?: string) =>
        record('settings.get', (_r, settings) => settings.get(name)),
      set: (values: Record<string, unknown>, confirmed?: boolean) =>
        record('settings.set', (_r, settings) =>
          settings.set(values, asking(confirmed)),
        ),
    },
    git: {
      status: async () => {
        if (!opts.bridge.gitAction) {
          return {ok: false, summary: 'Git actions are unavailable here'};
        }

        const res = await opts.bridge.gitAction({action: 'status'});
        subActions.push({tool: 'git.status', summary: res.summary, ok: res.ok});

        return unwrapToolResult(res);
      },
      stageAll: async () => {
        if (!opts.bridge.gitAction) {
          return {ok: false, summary: 'Git actions are unavailable here'};
        }

        const res = await opts.bridge.gitAction({action: 'stage_all'});
        subActions.push({
          tool: 'git.stageAll',
          summary: res.summary,
          ok: res.ok,
        });

        return res;
      },
      commit: async (message: string | {message?: string}) => {
        if (!opts.bridge.gitAction) {
          return {ok: false, summary: 'Git actions are unavailable here'};
        }

        let msg = '';

        if (typeof message === 'string') {
          msg = message;
        } else if (typeof message?.message === 'string') {
          msg = message.message;
        }

        const res = await opts.bridge.gitAction({
          action: 'commit',
          message: msg,
        });

        subActions.push({tool: 'git.commit', summary: res.summary, ok: res.ok});

        return res;
      },
      push: async () => {
        if (!opts.bridge.gitAction) {
          return {ok: false, summary: 'Git actions are unavailable here'};
        }

        const res = await opts.bridge.gitAction({action: 'push'});
        subActions.push({tool: 'git.push', summary: res.summary, ok: res.ok});

        return res;
      },
      pull: async () => {
        if (!opts.bridge.gitAction) {
          return {ok: false, summary: 'Git actions are unavailable here'};
        }

        const res = await opts.bridge.gitAction({action: 'pull'});
        subActions.push({tool: 'git.pull', summary: res.summary, ok: res.ok});

        return res;
      },
    },
  };

  try {
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timedOut = () =>
        reject(new Error(`Script timed out after ${timeoutMs}ms`));
    });

    startTimer();
    const runPromise = evalIsolatedVoiceScript(rawCode, guarded(app, proceed));

    const output = await Promise.race([runPromise, timeoutPromise]);
    if (stopped()) throw new Error('Stopped');
    const failedSub = subActions.filter(a => !a.ok);
    const allFailed =
      subActions.length > 0 && failedSub.length === subActions.length;

    const answer = {
      ok: !allFailed,
      summary: summarizeSubActions(title, subActions),
      ...(failedSub.length > 0
        ? {
            detail: `Did not work: ${failedSub.map(a => a.summary).join('; ')}`,
          }
        : {}),
    };

    const around = {
      steps: subActions,
      ...(navigated ? {navigated: true} : {}),
    };

    const room =
      MAX_ANSWER_CHARS - JSON.stringify({...answer, data: around}).length;

    return {
      ...answer,
      data: {
        result: sanitizeResult(output, Math.max(room, MIN_RESULT_CHARS)),
        ...around,
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);

    return {
      ok: false,
      summary: stopped() ? 'Stopped' : `Script error: ${title}`,
      detail: stopped()
        ? `The user stopped it. Done before that: ${subActions.map(a => a.summary).join('; ') || 'nothing'}.`
        : message,
      ...(subActions.length > 0 || navigated
        ? {
            data: {
              steps: subActions,
              ...(navigated ? {navigated: true} : {}),
            },
          }
        : {}),
    };
  } finally {
    ended = true;
    stopTimer();
  }
}
