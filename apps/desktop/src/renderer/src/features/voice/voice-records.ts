import type {Bot} from '@n8n-werk/protocol/host-api/bots';
import type {PortableApi} from '@n8n-werk/protocol/host-api/ipc';
import type {TodoItem} from '@n8n-werk/protocol/host-api/todos';

import {bestOptions, pickOption} from './screen-rules';
import type {VoiceAppTool} from './voice-app-tool';
import type {VoiceConsent} from './voice-consent';
import type {
  VoiceBotTrigger,
  VoiceRecords,
  VoiceToolResult,
} from './voice-types';

type Host = Pick<
  PortableApi,
  | 'todosCreate'
  | 'todosUpdate'
  | 'todosDelete'
  | 'todosSnapshot'
  | 'memoryApply'
  | 'memoryFind'
  | 'linkThreadTask'
  | 'listBots'
  | 'mcp'
>;

const DAY = /^(?:today|tomorrow|\d{4}-\d{2}-\d{2})$/;

/** A date for tomorrow, which stays that day; the word would still say tomorrow when it comes. */
function dayToSave(day: string): string | null {
  if (day === 'none') return null;
  if (day !== 'tomorrow') return day;
  const date = new Date();
  date.setDate(date.getDate() + 1);

  return date.toLocaleDateString('en-CA');
}

const dayLabel = (day: string): string =>
  DAY.test(day) && day.includes('-')
    ? new Date(`${day}T12:00:00`).toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
      })
    : day;

const notADay = (day: string): VoiceToolResult => ({
  ok: false,
  summary: `"${day}" is not a day`,
  detail: 'Use today, tomorrow or a date such as 2026-01-31.',
});

/** A bot as a request changes it: what `update` takes back, with the ids that keep a routine the same one. */
const botFacts = (bot: Bot) => ({
  name: bot.name,
  job: bot.job.slice(0, 600),
  apps: bot.mcpServers,
  routines: bot.routines.map(({id, prompt, schedule, enabled}) => ({
    id,
    prompt,
    schedule,
    enabled,
  })),
  triggers: (bot.triggers ?? []).map(({id, when, prompt, enabled}) => ({
    id,
    ...(when.source === 'loop'
      ? {event: when.event, ...(when.match ? {match: when.match} : {})}
      : {when}),
    prompt,
    enabled,
  })),
});

/** An event of n8n Werk by its name, or any other trigger as `list` gave it. */
const asTrigger = ({event, match, when, ...rest}: VoiceBotTrigger) => ({
  ...rest,
  when: when ?? {source: 'loop', event, ...(match ? {match} : {})},
});

/** When a bot starts by itself, or an empty string when it never does. */
function whenItRuns(bot: Bot): string {
  const next = Math.min(
    ...bot.routines.flatMap(r => (r.enabled && r.nextRunAt) || []),
  );

  const events = (bot.triggers ?? []).filter(t => t.enabled).length;

  return [
    Number.isFinite(next)
      ? `first run ${new Date(next).toLocaleString('en-US', {weekday: 'long', hour: 'numeric', minute: '2-digit'})}`
      : '',
    events ? `${events === 1 ? 'one trigger' : `${events} triggers`} on` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

const MAX_UNDO = 20;

/** Not archived. */
const inUse = (entry: {status?: string}): boolean => entry.status !== 'stale';

/** The one thing a name means, or the answer that says why nothing was done. */
function onlyOne<T>(
  options: readonly T[],
  wanted: string,
  label: (option: T) => string,
  none: string,
): T | VoiceToolResult {
  const fits = bestOptions(options, wanted, label);
  const [first] = fits;
  if (first && fits.length === 1) return first;

  const names = (first ? fits : options).map(label);

  if (!first) {
    return {
      ok: false,
      summary: none,
      detail: `There are: ${names.slice(0, 20).join('; ') || 'none'}`,
    };
  }

  return {
    ok: false,
    summary: `Several fit "${wanted}"`,
    detail:
      new Set(names).size === 1
        ? `Nothing was changed. ${names.length} of them are called "${names[0]}", so open that page and let the user pick.`
        : `Nothing was changed. Ask which one they mean: ${names.slice(0, 8).join('; ')}.`,
  };
}

export interface VoiceRecordsDeps {
  host: Host;
  appTool: VoiceAppTool;
  consent: VoiceConsent;
}

/** Changes what people ask voice for most, the way the app's own forms save it, and says what was really saved. */
export function createVoiceRecords({
  host,
  appTool,
  consent,
}: VoiceRecordsDeps): VoiceRecords {
  const findTask = async (
    title: string,
    finished = false,
  ): Promise<TodoItem | VoiceToolResult> => {
    const {tasks} = await host.todosSnapshot();

    return onlyOne(
      tasks.filter(t => t.completed === finished && !t.dismissed),
      title,
      t => t.title,
      `No task matches "${title}"`,
    );
  };

  const findBot = async (name: string): Promise<Bot | VoiceToolResult> => {
    const {bots} = await host.listBots();

    return (
      bots.find(b => b.id === name) ??
      onlyOne(bots, name, b => b.name, `There is no bot called "${name}"`)
    );
  };

  /** Apps by the names they are connected under, and the ones that aren't connected. */
  const matchApps = async (apps: readonly string[]) => {
    const names = apps.length
      ? (await host.mcp({type: 'mcp.list'})).servers.map(s => s.name)
      : [];

    const matched = apps.map(app => pickOption(names, app, n => n));

    return {
      connected: matched.filter(app => app !== undefined),
      missing: apps.filter((_app, i) => !matched[i]),
    };
  };

  /** How to take back what was removed in this session, latest last. */
  const removed: {what: string; restore: () => Promise<unknown>}[] = [];

  const canUndo = (what: string, restore: () => Promise<unknown>): string => {
    removed.push({what, restore});
    if (removed.length > MAX_UNDO) removed.shift();

    return 'app.undo() brings it back.';
  };

  const openTasks = async () =>
    (await host.todosSnapshot()).tasks.filter(
      t => !t.completed && !t.dismissed,
    );

  return {
    addTask: async ({title, day, notes}) => {
      if (!title?.trim()) return {ok: false, summary: 'The task has no title'};

      if (day && !DAY.test(day)) return notADay(day);

      const task = await host.todosCreate({
        title: title.trim(),
        ...(notes ? {notes} : {}),
        ...(day ? {plannedFor: dayToSave(day)} : {}),
      });

      return {
        ok: true,
        summary: `Added the task "${task.title}"${task.plannedFor ? ` for ${dayLabel(task.plannedFor)}` : ''}`,
      };
    },
    completeTask: async (title, done = true) => {
      const tasks = done
        ? await openTasks()
        : (await host.todosSnapshot()).tasks.filter(t => t.completed);

      const task = pickOption(tasks, title, t => t.title);

      if (!task) {
        return {
          ok: false,
          summary: `No task matches "${title}"`,
          detail: `Tasks: ${
            tasks
              .map(t => t.title)
              .slice(0, 20)
              .join('; ') || 'none'
          }`,
        };
      }

      await host.todosUpdate({id: task.id, completed: done});

      return {
        ok: true,
        summary: done ? `Finished "${task.title}"` : `Reopened "${task.title}"`,
      };
    },
    listTasks: async () => {
      const tasks = await openTasks();

      return {
        ok: true,
        summary: `${tasks.length} open tasks`,
        data: {
          tasks: tasks
            .slice(0, 40)
            .map(t => ({title: t.title, day: t.plannedFor ?? null})),
        },
      };
    },
    remember: async text => {
      const entry = await host.memoryApply(
        {kind: 'user'},
        {
          kind: 'add',
          fields: {text: text.trim().slice(0, 400), confidence: 'observed'},
        },
      );

      return entry
        ? {ok: true, summary: `Remembered: ${entry.text}`}
        : {ok: false, summary: 'It was not saved'};
    },
    listMemories: async () => {
      const entries = (
        await host.memoryFind({scopes: [{kind: 'user'}], limit: 30})
      ).filter(inUse);

      return {
        ok: true,
        summary: `${entries.length} memories about you`,
        data: {memories: entries.map(e => e.text)},
      };
    },
    updateTask: async (title, {title: name, day, notes}) => {
      if (day && day !== 'none' && !DAY.test(day)) return notADay(day);
      const task = await findTask(title);
      if ('ok' in task) return task;

      const saved = await host.todosUpdate({
        id: task.id,
        ...(name?.trim() ? {title: name.trim()} : {}),
        ...(notes !== undefined ? {notes} : {}),
        ...(day ? {plannedFor: dayToSave(day)} : {}),
      });

      return {
        ok: true,
        summary: `Saved "${saved.title}"${saved.plannedFor ? ` for ${dayLabel(saved.plannedFor)}` : ''}`,
      };
    },
    deleteTask: async (title, ask) => {
      const task = await findTask(title);
      if ('ok' in task) return task;

      // It belongs to another service and other people may use it there, so it only leaves this list.
      if (task.source !== 'local') {
        await host.todosUpdate({id: task.id, dismissed: true});

        return {
          ok: true,
          summary: `Hid "${task.title}" here`,
          detail: `It is still in the service it comes from. Say so. ${canUndo(task.title, () => host.todosUpdate({id: task.id, dismissed: false}))}`,
        };
      }

      const wait = consent(`Delete the task "${task.title}"`, ask, task.id);
      if (wait) return wait;
      await host.todosDelete(task.id);
      let id: string | undefined;

      return {
        ok: true,
        summary: `Deleted the task "${task.title}"`,
        detail: canUndo(task.title, async () => {
          // Kept between tries, so one that failed halfway goes on with the same task.
          id ??= (
            await host.todosCreate({
              title: task.title,
              source: 'local',
              plannedFor: task.plannedFor,
              workspaceId: task.workspaceId ?? null,
              ...(task.notes ? {notes: task.notes} : {}),
            })
          ).id;

          if (task.checklist.length) {
            await host.todosUpdate({id, checklist: task.checklist});
          }

          if (task.linkedThreadId) {
            try {
              await host.linkThreadTask(task.linkedThreadId, {
                source: 'local',
                ref: id,
              });
            } catch {
              // The thread may be deleted by now. The task matters more.
              return 'It is no longer linked to its thread. Say so.';
            }
          }

          return undefined;
        }),
      };
    },
    forget: async (about, ask) => {
      const entries = (
        await host.memoryFind({scopes: [{kind: 'user'}], limit: 100})
      ).filter(inUse);

      const entry = onlyOne(
        entries,
        about,
        e => e.text,
        `Nothing saved is about "${about}"`,
      );

      if ('ok' in entry) return entry;
      const wait = consent(`Forget "${entry.text}"`, ask, entry.id);
      if (wait) return wait;

      const mark = (status: 'stale' | 'active') =>
        host.memoryApply(entry.scope, {
          kind: 'update',
          entryId: entry.id,
          fields: {},
          status,
        });

      await mark('stale');

      return {
        ok: true,
        summary: `Archived "${entry.text}"`,
        detail: `Agents no longer see it. The Memory page can delete it for good. ${canUndo(entry.text, () => mark('active'))}`,
      };
    },
    undo: async () => {
      const last = removed.at(-1);

      if (!last) {
        return {
          ok: false,
          summary: 'There is nothing to bring back',
          detail:
            'Only tasks and memories removed by voice in this session can be.',
        };
      }

      // Forgotten only once it is back, so a failed try can be repeated.
      const note = await last.restore();
      removed.pop();

      return {
        ok: true,
        summary: `Brought back "${last.what}"`,
        ...(typeof note === 'string' ? {detail: note} : {}),
      };
    },
    listBots: async () => {
      const {bots} = await host.listBots();

      return {
        ok: true,
        summary: `${bots.length} bots`,
        data: {bots: bots.map(botFacts)},
      };
    },
    getBot: async name => {
      const bot = await findBot(name);

      return 'ok' in bot
        ? bot
        : {ok: true, summary: bot.name, data: {...botFacts(bot)}};
    },
    createBot: async ({name, job, apps, routines = [], triggers = []}, ask) => {
      // A bot made without its app looks fine and then can't do its job.
      if (!Array.isArray(apps)) {
        return {
          ok: false,
          summary: 'The bot was not made: apps is missing',
          detail:
            'Pass apps: every app or service the job needs, such as Linear, or [] when it needs none.',
        };
      }

      const {connected, missing} = await matchApps(apps);

      const made = await appTool({
        tool: 'werk_bots',
        input: {
          action: 'create',
          name,
          job,
          apps: connected,
          routines,
          triggers: triggers.map(asTrigger),
        },
        threadId: null,
        ask,
      });

      if (!made.ok) return made;

      // From what was saved, so a bot that never starts by itself is not reported as one that does.
      const bot = await findBot(name);
      if ('ok' in bot) return bot;
      const when = whenItRuns(bot);

      return {
        ok: true,
        summary: `Made the bot ${bot.name}${when ? `, ${when}` : ''}`,
        detail: [
          when
            ? ''
            : 'It has no routine and no trigger, so it only works when someone writes to it. If they asked for a time or for "whenever", add it now with app.bots.update.',
          missing.length
            ? `Not connected, so it can't use them yet: ${missing.join(', ')}. Say so.`
            : '',
        ]
          .filter(Boolean)
          .join(' '),
      };
    },
    updateBot: async (name, changes, ask) => {
      const bot = await findBot(name);
      if ('ok' in bot) return bot;
      const {apps, triggers, ...rest} = changes;
      const {connected, missing} = await matchApps(apps ?? []);

      const saved = await appTool({
        tool: 'werk_bots',
        input: {
          ...rest,
          action: 'update',
          bot: bot.id,
          ...(apps ? {apps: connected} : {}),
          ...(triggers ? {triggers: triggers.map(asTrigger)} : {}),
        },
        threadId: null,
        ask,
      });

      if (!saved.ok) return saved;
      const now = (await host.listBots()).bots.find(b => b.id === bot.id);

      return {
        ok: true,
        summary: `Saved ${now?.name ?? bot.name}`,
        ...(missing.length
          ? {detail: `Not connected: ${missing.join(', ')}. Say so.`}
          : {}),
        ...(now ? {data: {...botFacts(now)}} : {}),
      };
    },
    deleteBot: async name => {
      const bot = await findBot(name);
      if ('ok' in bot) return bot;

      return {
        ok: false,
        summary: `${bot.name} was not deleted`,
        detail:
          'A deleted bot is gone for good, so that is for the user to do on its page. Say so in a few words, open the bot with app.ui.openBot, and offer to pause its routines and triggers instead.',
      };
    },
    appTool,
  };
}
