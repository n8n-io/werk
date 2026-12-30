import type {PortableApi} from '@n8n-werk/protocol/host-api/ipc';
import {Schedule} from '@n8n-werk/protocol/host-api/schedule';

import {pickOption} from './screen-rules';
import type {VoiceRecords} from './voice-types';

type Host = Pick<
  PortableApi,
  | 'todosCreate'
  | 'todosUpdate'
  | 'todosSnapshot'
  | 'memoryApply'
  | 'memoryFind'
  | 'saveBot'
  | 'listBots'
  | 'mcp'
>;

const DAY = /^(?:today|tomorrow|\d{4}-\d{2}-\d{2})$/;

const dayLabel = (day: string): string =>
  DAY.test(day) && day.includes('-')
    ? new Date(`${day}T12:00:00`).toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric',
      })
    : day;

/** Adds what people ask voice for most, the way the app's own forms save it, and says what was really saved. */
export function createVoiceRecords(host: Host): VoiceRecords {
  const openTasks = async () =>
    (await host.todosSnapshot()).tasks.filter(t => !t.completed);

  return {
    addTask: async ({title, day, notes}) => {
      if (!title?.trim()) return {ok: false, summary: 'The task has no title'};

      if (day && !DAY.test(day)) {
        return {
          ok: false,
          summary: `"${day}" is not a day`,
          detail: 'Use today, tomorrow or a date such as 2026-01-31.',
        };
      }

      const task = await host.todosCreate({
        title: title.trim(),
        ...(notes ? {notes} : {}),
        ...(day ? {plannedFor: day} : {}),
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
      const entries = await host.memoryFind({
        scopes: [{kind: 'user'}],
        limit: 30,
      });

      return {
        ok: true,
        summary: `${entries.length} memories about you`,
        data: {memories: entries.map(e => e.text)},
      };
    },
    createBot: async ({name, job, apps, routine}) => {
      // A bot made without its app looks fine and then can't do its job.
      if (!Array.isArray(apps)) {
        return {
          ok: false,
          summary: 'The bot was not made: apps is missing',
          detail:
            'Pass apps: every app or service the job needs, such as Linear, or [] when it needs none.',
        };
      }

      const {bots} = await host.listBots();

      if (bots.some(b => b.name.toLowerCase() === name.trim().toLowerCase())) {
        return {
          ok: false,
          summary: `There is already a bot called ${name}`,
          detail: 'Change that one with do_on_screen, or use another name.',
        };
      }

      const schedule = routine ? Schedule.safeParse(routine.schedule) : null;

      if (schedule && !schedule.success) {
        return {
          ok: false,
          summary: 'That schedule is not valid',
          detail: schedule.error.issues[0]?.message,
        };
      }

      const connected = apps.length
        ? (await host.mcp({type: 'mcp.list'})).servers.map(s => s.name)
        : [];

      const matched = apps.map(app => pickOption(connected, app, n => n));
      const missing = apps.filter((_app, i) => !matched[i]);

      const bot = await host.saveBot(null, {
        name: name.trim(),
        job: job.trim(),
        mcpServers: matched.filter(app => app !== undefined),
        policy: 'ask',
        routines:
          routine && schedule
            ? [{prompt: routine.prompt, schedule: schedule.data, enabled: true}]
            : [],
      });

      const next = bot.routines[0]?.nextRunAt;

      return {
        ok: true,
        summary: `Made the bot ${bot.name}${next ? `, first run ${new Date(next).toLocaleString('en-US', {weekday: 'long', hour: 'numeric', minute: '2-digit'})}` : ''}`,
        ...(missing.length
          ? {
              detail: `Not connected, so it can't use them yet: ${missing.join(', ')}. Say so.`,
            }
          : {}),
      };
    },
  };
}
