import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

import type {McpService} from '@n8n-werk/mcp';
import type {
  TodoConnectionState,
  TodoSourceConfig,
  TodoSourceId,
  TodoStatusOption,
  TodoStatusType,
} from '@n8n-werk/protocol/host-api/todos';

import {asRecord, asString, parseJsonLoose} from '../mcp-results';

export {asRecord, asString, parseJsonLoose};
import {LINEAR_DEFAULT_STATUSES, NOTION_DEFAULT_STATUSES} from './capabilities';

const execFileAsync = promisify(execFile);

export interface RemoteTodoRecord {
  externalId: string;
  key?: string;
  url?: string;
  title: string;
  notes?: string;
  remoteStatus?: TodoStatusOption;
  completed: boolean;
  remoteDue?: string | null;
  assignee?: string | null;
  priority?: string | null;
  team?: string | null;
  labels?: string[];
  statusOptions?: TodoStatusOption[];
  updatedAt: number;
}

interface AdapterSyncResult {
  items: RemoteTodoRecord[];
  connectionState: TodoConnectionState;
  error?: string;
}

export interface TodoAdapter {
  id: TodoSourceId;
  connectionState(
    mcp: McpService,
    config: TodoSourceConfig,
  ): TodoConnectionState;
  sync(mcp: McpService, config: TodoSourceConfig): Promise<AdapterSyncResult>;
  create?(
    mcp: McpService,
    config: TodoSourceConfig,
    input: {title: string; notes?: string; plannedFor?: string | null},
  ): Promise<RemoteTodoRecord>;
  update?(
    mcp: McpService,
    config: TodoSourceConfig,
    item: RemoteTodoRecord,
    patch: {
      title?: string;
      notes?: string;
      completed?: boolean;
      statusId?: string;
      plannedFor?: string | null;
    },
  ): Promise<Partial<RemoteTodoRecord> | void>;
  remove?(
    mcp: McpService,
    config: TodoSourceConfig,
    item: RemoteTodoRecord,
  ): Promise<void>;
  postComment?(
    mcp: McpService,
    config: TodoSourceConfig,
    item: RemoteTodoRecord,
    body: string,
  ): Promise<{ok: boolean; error?: string}>;
}

export function mcpConnectionState(
  mcp: McpService,
  serverName: string,
): TodoConnectionState {
  const status = mcp.server(serverName);
  if (!status) return 'disconnected';

  switch (status.state) {
    case 'connected':
      return 'connected';
    case 'needs-auth':
    case 'authorizing':
      return 'needs-auth';
    case 'error':
      return 'error';
    case 'starting':
    case 'idle':
      return status.signedIn ? 'connected' : 'disconnected';
    default:
      return 'disconnected';
  }
}

export function extractArray(parsed: unknown, keys: string[]): unknown[] {
  if (Array.isArray(parsed)) return parsed;
  const obj = asRecord(parsed);
  if (!obj) return [];

  for (const key of keys) {
    const val = obj[key];
    if (Array.isArray(val)) return val;
    const nested = asRecord(val);
    if (nested && Array.isArray(nested.nodes)) return nested.nodes;
  }

  return [];
}

function pickTool(
  mcp: McpService,
  serverName: string,
  candidates: readonly string[],
): string | null {
  const tools = mcp.server(serverName)?.tools ?? [];
  const names = new Set(tools.map(t => t.name));

  for (const candidate of candidates) {
    if (names.has(candidate)) return candidate;
  }

  // Fallback: normalized match ignoring hyphens/underscores
  const norm = (s: string) => s.toLowerCase().replace(/[-_]/g, '');
  const byNorm = new Map(tools.map(t => [norm(t.name), t.name]));

  for (const candidate of candidates) {
    const match = byNorm.get(norm(candidate));
    if (match) return match;
  }

  return null;
}

export function extractLabels(raw: unknown): string[] | undefined {
  const arr = Array.isArray(raw)
    ? raw
    : Array.isArray(asRecord(raw)?.nodes)
      ? (asRecord(raw)!.nodes as unknown[])
      : [];

  const out = arr
    .map(item => asString(item) ?? asString(asRecord(item)?.name))
    .filter((v): v is string => Boolean(v));

  return out.length > 0 ? out : undefined;
}

function mapLinearPriority(raw: unknown): string | undefined {
  if (typeof raw === 'string') return asString(raw);

  switch (raw) {
    case 1:
      return 'Urgent';
    case 2:
      return 'High';
    case 3:
      return 'Medium';
    case 4:
      return 'Low';
    default:
      return undefined;
  }
}

function mapLinearStatusType(raw?: string): TodoStatusType {
  const lower = (raw ?? '').toLowerCase();
  if (lower.includes('backlog') || lower.includes('triage')) return 'backlog';
  if (lower.includes('cancel') || lower.includes('duplicate'))
    return 'canceled';
  if (lower.includes('done') || lower.includes('complete')) return 'completed';
  if (
    lower.includes('progress') ||
    lower.includes('review') ||
    lower === 'started'
  )
    return 'started';

  return 'unstarted';
}

function resolveDueDate(
  plannedFor: string | null | undefined,
): string | undefined {
  if (!plannedFor) return undefined;
  const now = new Date();
  if (plannedFor === 'today') return now.toISOString().slice(0, 10);

  if (plannedFor === 'tomorrow') {
    const d = new Date(now.getTime() + 86_400_000);

    return d.toISOString().slice(0, 10);
  }

  return plannedFor;
}

const localAdapter: TodoAdapter = {
  id: 'local',
  connectionState: () => 'built-in',
  sync: async () => ({items: [], connectionState: 'built-in'}),
};

const linearAdapter: TodoAdapter = {
  id: 'linear',
  connectionState: mcp => mcpConnectionState(mcp, 'linear'),
  async sync(mcp, config) {
    const server = config.mcpServer ?? 'linear';
    const args: Record<string, unknown> = {
      limit: 50,
      includeArchived: false,
    };

    if (!config.scope || config.scope === 'assigned-to-me') {
      args.assignee = 'me';
    }

    const res = await mcp.callToolRaw(server, 'list_issues', args);

    if (!res.ok) {
      return {
        items: [],
        connectionState: res.needsAuth ? 'needs-auth' : 'error',
        error: res.error,
      };
    }

    const parsed = parseJsonLoose(res.text, res.structuredContent);
    const rows = extractArray(parsed, ['issues', 'nodes', 'items', 'data']);
    const now = Date.now();
    const items: RemoteTodoRecord[] = [];

    for (const row of rows) {
      const r = asRecord(row);
      if (!r) continue;
      const externalId = asString(r.id) ?? asString(r.identifier);
      const title = asString(r.title);
      if (!externalId || !title) continue;

      const stateObj = asRecord(r.state) ?? asRecord(r.status);
      const stateLabel =
        asString(stateObj?.name) ??
        asString(r.status) ??
        asString(r.state) ??
        'Todo';

      const stateId =
        asString(stateObj?.id) ?? stateLabel.toLowerCase().replace(/\s+/g, '-');

      const stateType = mapLinearStatusType(
        asString(stateObj?.type) ?? stateLabel,
      );

      const completed = stateType === 'completed' || stateType === 'canceled';
      const updatedStr = asString(r.updatedAt);
      const assigneeObj = asRecord(r.assignee);
      const assignee =
        asString(assigneeObj?.name) ??
        asString(assigneeObj?.displayName) ??
        asString(r.assignee) ??
        null;

      const priority =
        asString(r.priorityLabel) ?? mapLinearPriority(r.priority) ?? null;

      const teamObj = asRecord(r.team);
      const team = asString(teamObj?.name) ?? asString(r.team) ?? null;
      const labels = extractLabels(r.labels);

      items.push({
        externalId,
        key: asString(r.identifier),
        url: asString(r.url),
        title,
        notes: asString(r.description),
        remoteStatus: {id: stateId, label: stateLabel, type: stateType},
        completed,
        remoteDue: asString(r.dueDate) ?? null,
        assignee,
        priority,
        team,
        ...(labels ? {labels} : {}),
        statusOptions: LINEAR_DEFAULT_STATUSES,
        updatedAt: updatedStr ? Date.parse(updatedStr) || now : now,
      });
    }

    return {items, connectionState: 'connected'};
  },
  async update(mcp, config, item, patch) {
    const server = config.mcpServer ?? 'linear';
    const args: Record<string, unknown> = {id: item.externalId};

    if (patch.statusId) {
      const opt =
        item.statusOptions?.find(s => s.id === patch.statusId) ??
        LINEAR_DEFAULT_STATUSES.find(s => s.id === patch.statusId);

      args.state = opt?.label ?? patch.statusId;
    } else if (patch.completed !== undefined) {
      args.state = patch.completed ? 'Done' : 'Todo';
    } else {
      return;
    }

    const res = await mcp.callToolRaw(server, 'save_issue', args);
    if (!res.ok) throw new Error(res.error ?? 'Failed to update Linear issue.');

    if (patch.statusId) {
      const opt =
        item.statusOptions?.find(s => s.id === patch.statusId) ??
        LINEAR_DEFAULT_STATUSES.find(s => s.id === patch.statusId);

      if (opt) {
        return {
          remoteStatus: opt,
          completed: opt.type === 'completed' || opt.type === 'canceled',
        };
      }
    } else if (patch.completed !== undefined) {
      const opt = patch.completed
        ? LINEAR_DEFAULT_STATUSES.find(s => s.id === 'done')!
        : LINEAR_DEFAULT_STATUSES.find(s => s.id === 'todo')!;

      return {remoteStatus: opt, completed: patch.completed};
    }
  },
  async postComment(mcp, config, item, body) {
    const server = config.mcpServer ?? 'linear';
    const res = await mcp.callToolRaw(server, 'save_comment', {
      issueId: item.externalId,
      body,
    });

    return res.ok
      ? {ok: true}
      : {ok: false, error: res.error ?? 'Failed to post Linear comment.'};
  },
};

const todoistAdapter: TodoAdapter = {
  id: 'todoist',
  connectionState: mcp => mcpConnectionState(mcp, 'todoist'),
  async sync(mcp, config) {
    const server = config.mcpServer ?? 'todoist';
    const listTool =
      pickTool(mcp, server, [
        'find-tasks',
        'find_tasks',
        'get_tasks',
        'list_tasks',
        'find-tasks-by-date',
      ]) ?? 'find-tasks';

    const res = await mcp.callToolRaw(server, listTool, {});

    if (!res.ok) {
      return {
        items: [],
        connectionState: res.needsAuth ? 'needs-auth' : 'error',
        error: res.error,
      };
    }

    const parsed = parseJsonLoose(res.text, res.structuredContent);
    const rows = extractArray(parsed, ['tasks', 'results', 'items', 'data']);
    const now = Date.now();
    const items: RemoteTodoRecord[] = [];

    for (const row of rows) {
      const r = asRecord(row);
      if (!r) continue;
      const externalId = asString(r.id);
      const title = asString(r.content) ?? asString(r.title);
      if (!externalId || !title) continue;
      const dueObj = asRecord(r.due);
      const dueDate =
        asString(dueObj?.date) ??
        asString(r.dueDate) ??
        asString(r.due) ??
        null;

      items.push({
        externalId,
        url: asString(r.url),
        title,
        notes: asString(r.description),
        completed: Boolean(r.checked ?? r.isCompleted ?? r.is_completed),
        remoteDue: dueDate,
        updatedAt: now,
      });
    }

    return {items, connectionState: 'connected'};
  },
  async create(mcp, config, input) {
    const server = config.mcpServer ?? 'todoist';
    const tool =
      pickTool(mcp, server, [
        'add-tasks',
        'add_tasks',
        'create_task',
        'add_task',
      ]) ?? 'add-tasks';

    const due = resolveDueDate(input.plannedFor);
    const taskPayload: Record<string, unknown> = {
      content: input.title,
      ...(input.notes ? {description: input.notes} : {}),
      ...(due ? {dueString: due} : {}),
    };

    const args = tool.includes('tasks') ? {tasks: [taskPayload]} : taskPayload;
    const res = await mcp.callToolRaw(server, tool, args);
    if (!res.ok) throw new Error(res.error ?? 'Failed to create Todoist task.');

    const parsed = parseJsonLoose(res.text, res.structuredContent);
    const rows = extractArray(parsed, ['tasks', 'results', 'items']);
    const first = asRecord(rows[0] ?? parsed);

    return {
      externalId: asString(first?.id) ?? `tmp-${Date.now()}`,
      url: asString(first?.url),
      title: input.title,
      notes: input.notes,
      completed: false,
      remoteDue: due ?? null,
      updatedAt: Date.now(),
    };
  },
  async update(mcp, config, item, patch) {
    const server = config.mcpServer ?? 'todoist';

    if (patch.completed === true) {
      const completeTool = pickTool(mcp, server, [
        'complete-tasks',
        'complete_tasks',
        'complete_task',
        'close_task',
      ]);

      if (completeTool) {
        const args = completeTool.includes('tasks')
          ? {ids: [item.externalId]}
          : {id: item.externalId};

        const res = await mcp.callToolRaw(server, completeTool, args);
        if (!res.ok)
          throw new Error(res.error ?? 'Failed to complete Todoist task.');
      }
    }

    if (
      patch.title !== undefined ||
      patch.notes !== undefined ||
      patch.plannedFor !== undefined
    ) {
      const updateTool = pickTool(mcp, server, [
        'update-tasks',
        'update_tasks',
        'update_task',
      ]);

      if (updateTool) {
        const due = resolveDueDate(patch.plannedFor);
        const taskPatch: Record<string, unknown> = {
          id: item.externalId,
          ...(patch.title !== undefined ? {content: patch.title} : {}),
          ...(patch.notes !== undefined ? {description: patch.notes} : {}),
          ...(patch.plannedFor !== undefined
            ? {dueString: due ?? 'no date'}
            : {}),
        };

        const args = updateTool.includes('tasks')
          ? {tasks: [taskPatch]}
          : taskPatch;

        const res = await mcp.callToolRaw(server, updateTool, args);
        if (!res.ok)
          throw new Error(res.error ?? 'Failed to update Todoist task.');
      }
    }
  },
  async remove(mcp, config, item) {
    const server = config.mcpServer ?? 'todoist';
    const delTool = pickTool(mcp, server, [
      'delete-object',
      'delete_task',
      'delete-tasks',
    ]);

    if (!delTool) return;
    const args =
      delTool === 'delete-object'
        ? {type: 'task', id: item.externalId}
        : {id: item.externalId};

    const res = await mcp.callToolRaw(server, delTool, args);
    if (!res.ok) throw new Error(res.error ?? 'Failed to delete Todoist task.');
  },
  async postComment(mcp, config, item, body) {
    const server = config.mcpServer ?? 'todoist';
    const tool = pickTool(mcp, server, [
      'add-comments',
      'add_comment',
      'create_comment',
    ]);

    if (!tool) return {ok: false, error: 'Todoist MCP comment tool not found.'};
    const args = tool.includes('comments')
      ? {comments: [{taskId: item.externalId, content: body}]}
      : {taskId: item.externalId, content: body};

    const res = await mcp.callToolRaw(server, tool, args);

    return res.ok
      ? {ok: true}
      : {ok: false, error: res.error ?? 'Failed to post Todoist comment.'};
  },
};

const notionAdapter: TodoAdapter = {
  id: 'notion',
  connectionState: mcp => mcpConnectionState(mcp, 'notion'),
  async sync(mcp, config) {
    const server = config.mcpServer ?? 'notion';
    const res = await mcp.callToolRaw(server, 'notion-search', {
      query:
        config.scope && config.scope !== 'assigned-to-me'
          ? config.scope
          : 'task',
      query_type: 'internal',
    });

    if (!res.ok) {
      return {
        items: [],
        connectionState: res.needsAuth ? 'needs-auth' : 'error',
        error: res.error,
      };
    }

    const parsed = parseJsonLoose(res.text, res.structuredContent);
    const rows = extractArray(parsed, ['results', 'pages', 'items']);
    const now = Date.now();
    const items: RemoteTodoRecord[] = [];

    for (const row of rows.slice(0, 30)) {
      const r = asRecord(row);
      if (!r) continue;
      const externalId = asString(r.id);
      const title = asString(r.title);
      if (!externalId || !title) continue;

      items.push({
        externalId,
        url: asString(r.url),
        title,
        notes: asString(r.highlight),
        remoteStatus: NOTION_DEFAULT_STATUSES[0],
        completed: false,
        statusOptions: NOTION_DEFAULT_STATUSES,
        updatedAt: now,
      });
    }

    return {items, connectionState: 'connected'};
  },
  async update(mcp, config, item, patch) {
    if (!patch.statusId && patch.completed === undefined) return;
    const server = config.mcpServer ?? 'notion';
    const opt = patch.statusId
      ? NOTION_DEFAULT_STATUSES.find(s => s.id === patch.statusId)
      : patch.completed
        ? NOTION_DEFAULT_STATUSES[2]
        : NOTION_DEFAULT_STATUSES[0];

    if (!opt) return;

    const res = await mcp.callToolRaw(server, 'notion-update-page', {
      data: {
        page_id: item.externalId,
        command: 'update_properties',
        properties: {Status: opt.label},
      },
    });

    if (!res.ok) throw new Error(res.error ?? 'Failed to update Notion page.');

    return {
      remoteStatus: opt,
      completed: opt.type === 'completed',
    };
  },
};

interface GithubSearch {
  kind: 'issue' | 'pr';
  query: string;
}

/**
 * The searches behind each GitHub scope. GitHub's MCP server scopes `search_issues` to issues and
 * `search_pull_requests` to pull requests, so issues and PRs need separate searches.
 * `review-requested:@me` also matches PRs that request a review from one of the user's teams.
 */
function githubSearches(scope: string | undefined): GithubSearch[] {
  const assigned: GithubSearch[] = [
    {kind: 'pr', query: 'is:open is:pr assignee:@me'},
    {kind: 'issue', query: 'is:open is:issue assignee:@me'},
  ];

  if (scope === 'assigned-to-me') return assigned;

  return [
    {kind: 'pr', query: 'is:open is:pr review-requested:@me'},
    ...assigned,
  ];
}

/** `owner/repo` from a search result's `repository_url` or `html_url`. */
function githubRepo(r: Record<string, unknown>): string | undefined {
  const api = asString(r.repository_url)?.match(/\/repos\/([^/]+\/[^/]+)$/);
  if (api?.[1]) return api[1];
  const web = asString(r.html_url)?.match(
    /github\.com\/([^/]+\/[^/]+)\/(?:issues|pull)\//,
  );

  return web?.[1];
}

function githubRecord(row: unknown, now: number): RemoteTodoRecord | undefined {
  const r = asRecord(row);
  if (!r) return undefined;
  const title = asString(r.title);
  const num = typeof r.number === 'number' ? r.number : undefined;
  const key = num === undefined ? undefined : `${githubRepo(r) ?? ''}#${num}`;

  // Search results carry a numeric id that's unique across repos; a bare number isn't.
  const externalId =
    typeof r.id === 'number' ? String(r.id) : (asString(r.id) ?? key);

  if (!externalId || !title) return undefined;

  const assigneeObj = asRecord(r.assignee);
  const assignee =
    asString(assigneeObj?.login) ?? asString(asRecord(r.user)?.login) ?? null;

  const labels = extractLabels(r.labels);
  const updatedStr = asString(r.updated_at) ?? asString(r.updatedAt);

  return {
    externalId,
    key,
    url: asString(r.html_url) ?? asString(r.url),
    title,
    notes: asString(r.body),
    completed: asString(r.state) === 'closed',
    assignee,
    team: githubRepo(r) ?? null,
    ...(labels ? {labels} : {}),
    updatedAt: updatedStr ? Date.parse(updatedStr) || now : now,
  };
}

const githubAdapter: TodoAdapter = {
  id: 'github',
  connectionState: mcp => mcpConnectionState(mcp, 'github'),
  async sync(mcp, config) {
    const server = config.mcpServer ?? 'github';
    const issueTool =
      pickTool(mcp, server, ['search_issues']) ?? 'search_issues';

    // Older servers have no search_pull_requests; their search_issues takes `is:pr` as-is.
    const prTool = pickTool(mcp, server, ['search_pull_requests']) ?? issueTool;

    const results = await Promise.all(
      githubSearches(config.scope).map(({kind, query}) =>
        mcp.callToolRaw(server, kind === 'pr' ? prTool : issueTool, {
          q: query,
          query,
          perPage: 30,
        }),
      ),
    );

    // Keep the last good list rather than showing a partial one when any search fails.
    const failed = results.find(res => !res.ok);

    if (failed) {
      return {
        items: [],
        connectionState: failed.needsAuth ? 'needs-auth' : 'error',
        error: failed.error,
      };
    }

    const now = Date.now();
    const items: RemoteTodoRecord[] = [];
    const seen = new Set<string>();

    for (const res of results) {
      const parsed = parseJsonLoose(res.text, res.structuredContent);
      const rows = extractArray(parsed, ['items', 'issues', 'pull_requests']);

      for (const row of rows) {
        const rec = githubRecord(row, now);
        // A PR can be both assigned to the user and waiting on their review.
        if (!rec || seen.has(rec.externalId)) continue;
        seen.add(rec.externalId);
        items.push(rec);
      }
    }

    return {items, connectionState: 'connected'};
  },
};

const gmailAdapter: TodoAdapter = {
  id: 'gmail',
  connectionState: mcp => mcpConnectionState(mcp, 'gmail'),
  async sync(mcp, config) {
    const server = config.mcpServer ?? 'gmail';
    const query = config.scope || 'is:starred';
    const res = await mcp.callToolRaw(server, 'search_threads', {
      query,
      maxResults: 25,
    });

    if (!res.ok) {
      return {
        items: [],
        connectionState: res.needsAuth ? 'needs-auth' : 'error',
        error: res.error,
      };
    }

    const parsed = parseJsonLoose(res.text, res.structuredContent);
    const rows = extractArray(parsed, ['threads', 'items', 'messages']);
    const now = Date.now();
    const items: RemoteTodoRecord[] = [];

    for (const row of rows) {
      const r = asRecord(row);
      if (!r) continue;
      const externalId = asString(r.id) ?? asString(r.threadId);
      const title =
        asString(r.subject) ??
        asString(r.snippet)?.slice(0, 90) ??
        (externalId ? `Email thread ${externalId.slice(0, 8)}` : undefined);

      if (!externalId || !title) continue;

      items.push({
        externalId,
        url: `https://mail.google.com/mail/u/0/#inbox/${externalId}`,
        title,
        notes: asString(r.snippet),
        completed: false,
        updatedAt: now,
      });
    }

    return {items, connectionState: 'connected'};
  },
  async postComment(mcp, config, item, body) {
    const server = config.mcpServer ?? 'gmail';
    const res = await mcp.callToolRaw(server, 'create_draft', {
      threadId: item.externalId,
      body,
    });

    return res.ok
      ? {ok: true}
      : {ok: false, error: res.error ?? 'Failed to create Gmail draft.'};
  },
};

const remindersAdapter: TodoAdapter = {
  id: 'reminders',
  connectionState: (_mcp, config) => {
    if (process.platform !== 'darwin') return 'unavailable';

    return config.enabled ? 'connected' : 'disconnected';
  },
  async sync(_mcp, config) {
    if (process.platform !== 'darwin') {
      return {items: [], connectionState: 'unavailable'};
    }

    if (!config.enabled) {
      return {items: [], connectionState: 'disconnected'};
    }

    const script = `
      const app = Application('Reminders');
      const out = [];
      const listName = ${JSON.stringify(config.defaultList ?? '')};
      const lists = listName ? app.lists.whose({name: listName})() : app.lists();
      for (const list of lists) {
        const rems = list.reminders.whose({completed: false})();
        for (const r of rems.slice(0, 50)) {
          const due = r.dueDate();
          out.push({
            id: String(r.id()),
            title: String(r.name() || ''),
            notes: r.body() ? String(r.body()) : '',
            due: due ? due.toISOString().slice(0, 10) : null,
          });
        }
      }
      JSON.stringify(out);
    `;

    try {
      const {stdout} = await execFileAsync(
        'osascript',
        ['-l', 'JavaScript', '-e', script],
        {
          timeout: 10_000,
        },
      );

      const parsed = parseJsonLoose(stdout);
      const rows = Array.isArray(parsed) ? parsed : [];
      const now = Date.now();
      const items: RemoteTodoRecord[] = [];

      for (const row of rows) {
        const r = asRecord(row);
        if (!r) continue;
        const externalId = asString(r.id);
        const title = asString(r.title);
        if (!externalId || !title) continue;

        items.push({
          externalId,
          title,
          notes: asString(r.notes),
          completed: false,
          remoteDue: asString(r.due) ?? null,
          updatedAt: now,
        });
      }

      return {items, connectionState: 'connected'};
    } catch (err) {
      return {
        items: [],
        connectionState: 'error',
        error:
          err instanceof Error
            ? err.message
            : 'Could not read Apple Reminders.',
      };
    }
  },
};

export const TODO_ADAPTERS: Record<TodoSourceId, TodoAdapter> = {
  local: localAdapter,
  todoist: todoistAdapter,
  reminders: remindersAdapter,
  linear: linearAdapter,
  github: githubAdapter,
  notion: notionAdapter,
  gmail: gmailAdapter,
};
