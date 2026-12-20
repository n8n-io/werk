import type {VoiceAppSnapshot} from './voice-types';

export interface RealtimeFunctionTool {
  type: 'function';
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const VOICE_TOOLS: RealtimeFunctionTool[] = [
  {
    type: 'function',
    name: 'get_app_state',
    description:
      'Get the latest live state of n8n Loop: active project, active thread, open tabs, running/waiting/failed threads, pending approvals or questions, bots, open view, model, policy, and capabilities.',
    parameters: {type: 'object', properties: {}},
  },
  {
    type: 'function',
    name: 'read_thread',
    description:
      'Read recent messages, running tool status, errors, pending approvals, and file change count in the currently open thread so you can tell the user what happened or why something failed.',
    parameters: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'How many recent items to read (default 6, max 15).',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'switch_thread',
    description:
      'Switch to an existing thread by ID or title, step to the next/previous thread in the list, or jump to a waiting, unread, or failed thread.',
    parameters: {
      type: 'object',
      properties: {
        thread_id: {type: 'string', description: 'Exact thread ID if known.'},
        query: {
          type: 'string',
          description: 'Partial thread title or keywords to match.',
        },
        waiting: {
          type: 'boolean',
          description:
            'If true, jump to the most recent thread waiting for user input or approval.',
        },
        unread: {
          type: 'boolean',
          description: 'If true, jump to the most recent unread thread.',
        },
        failed: {
          type: 'boolean',
          description: 'If true, jump to the most recent failed thread.',
        },
        direction: {
          type: 'string',
          enum: ['next', 'previous'],
          description:
            'Move to the next or previous thread in the thread list.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'search_threads',
    description:
      'Search threads by keyword or filter by status (waiting, running, failed, unread, or all) without switching away.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional keywords to match in thread titles.',
        },
        status: {
          type: 'string',
          enum: ['all', 'waiting', 'running', 'failed', 'unread'],
          description: 'Optional status filter (defaults to all).',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'new_thread',
    description:
      'Start a new thread in the current project or a named project, optionally in a fresh git worktree, and optionally send an initial prompt right away.',
    parameters: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Project ID or name. Defaults to the active project.',
        },
        fresh_worktree: {
          type: 'boolean',
          description: 'Create a fresh git worktree for this thread.',
        },
        prompt: {
          type: 'string',
          description:
            'Initial message/task to send immediately after opening the new thread.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'manage_thread',
    description:
      'Manage a thread: rename, archive, unarchive/restore, delete, fork, export problem report, or import a thread.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'rename',
            'archive',
            'unarchive',
            'delete',
            'fork',
            'export',
            'import',
          ],
        },
        thread: {
          type: 'string',
          description:
            'Optional thread ID or title. Defaults to the currently open thread.',
        },
        title: {
          type: 'string',
          description: 'New title when action is rename.',
        },
        confirmed: {
          type: 'boolean',
          description:
            'Must be true when action is delete, after the user explicitly confirmed deleting that exact thread.',
        },
      },
      required: ['action'],
    },
  },
  {
    type: 'function',
    name: 'new_worktree',
    description:
      'Open the New Worktree dialog for the current or named git project.',
    parameters: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Project ID or name. Defaults to the active project.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'manage_worktrees',
    description:
      'Open the Worktree Manager for the current or named git project.',
    parameters: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Project ID or name. Defaults to the active project.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'switch_project',
    description: 'Switch to a different project/workspace by ID or name.',
    parameters: {
      type: 'object',
      properties: {
        project: {
          type: 'string',
          description: 'Project ID or name to switch to.',
        },
      },
      required: ['project'],
    },
  },
  {
    type: 'function',
    name: 'send_message',
    description:
      'Send a message or prompt to the active thread (or a specific thread). If the thread is already running, it steers or queues the message.',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'The exact message or task prompt to send.',
        },
        thread: {
          type: 'string',
          description:
            'Optional thread ID or title. Omit to send to the currently open thread.',
        },
        mode: {
          type: 'string',
          enum: ['steer', 'queue'],
          description:
            'When the thread is already running: steer redirects it now, queue waits until the turn finishes.',
        },
      },
      required: ['text'],
    },
  },
  {
    type: 'function',
    name: 'stop_turn',
    description:
      'Immediately interrupt/cancel the currently running agent turn in the active thread.',
    parameters: {type: 'object', properties: {}},
  },
  {
    type: 'function',
    name: 'respond_to_approval',
    description:
      'Approve or reject the currently pending tool approval or proposal card in the active thread.',
    parameters: {
      type: 'object',
      properties: {
        approved: {
          type: 'boolean',
          description: 'True to approve, false to reject/deny.',
        },
        note: {
          type: 'string',
          description: 'Optional note or reason to include with the decision.',
        },
        remember: {
          type: 'boolean',
          description: 'If true, remember this approval rule when supported.',
        },
      },
      required: ['approved'],
    },
  },
  {
    type: 'function',
    name: 'answer_question',
    description:
      'Answer or skip a pending ask_user question card in the active thread. Pass one answer per question (option label, yes/no, or text).',
    parameters: {
      type: 'object',
      properties: {
        answers: {
          type: 'array',
          description:
            'Answers corresponding to each question on the card in order (string, comma-separated for multi-select, or yes/no for confirm).',
          items: {type: 'string'},
        },
        skip: {
          type: 'boolean',
          description: 'If true, skip the question card.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'navigate_view',
    description:
      'Navigate to any Loop view or page: conversation (chat), changes (code review/diff), context, board, overview, bots, todos (tasks), memory, scratchpad, settings (with optional tab), usage, or new_artifact (new tab picker).',
    parameters: {
      type: 'object',
      properties: {
        view: {
          type: 'string',
          enum: [
            'conversation',
            'changes',
            'context',
            'board',
            'overview',
            'bots',
            'todos',
            'memory',
            'scratchpad',
            'settings',
            'usage',
            'new_artifact',
          ],
        },
        settings_tab: {
          type: 'string',
          enum: [
            'editor',
            'accessibility',
            'terminal',
            'shortcuts',
            'models',
            'agent',
            'mcp',
            'skills',
            'cloud',
            'updates',
            'flags',
          ],
          description:
            'Settings tab when view is settings (editor, accessibility, terminal, shortcuts, models, agent, mcp, skills, cloud, updates, flags).',
        },
        project: {
          type: 'string',
          description:
            'Optional project name/ID when opening board or overview.',
        },
      },
      required: ['view'],
    },
  },
  {
    type: 'function',
    name: 'control_ui',
    description:
      'Control Loop UI layout, tabs, panes, files, terminal, and browser: toggle/open/close sidebar or side panel, switch panel tab, dock panel right or bottom, step next/previous tab, switch or close a tab by name, split pane right or down, toggle/open terminal, open browser URL, open/create/search files, or open command palette.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [
            'toggle_sidebar',
            'open_sidebar',
            'close_sidebar',
            'toggle_terminal',
            'open_terminal',
            'open_browser',
            'next_tab',
            'previous_tab',
            'switch_tab',
            'close_tab',
            'split_right',
            'split_down',
            'toggle_panel',
            'open_panel',
            'close_panel',
            'set_panel_tab',
            'dock_panel_right',
            'dock_panel_bottom',
            'open_file',
            'create_file',
            'search_files',
            'open_command_palette',
          ],
        },
        url: {
          type: 'string',
          description: 'URL to open when action is open_browser.',
        },
        path: {
          type: 'string',
          description:
            'File path or filename to search/open when action is open_file.',
        },
        tab: {
          type: 'string',
          description:
            'Tab title, kind, or "chat" when action is switch_tab or close_tab.',
        },
        panel_tab: {
          type: 'string',
          enum: [
            'changes',
            'files',
            'agents',
            'ports',
            'scripts',
            'schedules',
            'issue',
          ],
        },
      },
      required: ['action'],
    },
  },
  {
    type: 'function',
    name: 'open_bot',
    description:
      'Open a specific Loop bot conversation by name or ID, and optionally send it a message.',
    parameters: {
      type: 'object',
      properties: {
        bot: {type: 'string', description: 'Bot name or ID.'},
        message: {
          type: 'string',
          description: 'Optional message to send to the bot after opening it.',
        },
      },
      required: ['bot'],
    },
  },
  {
    type: 'function',
    name: 'set_model',
    description:
      'Switch the active AI model, reasoning effort level, or subagent model/effort for Loop.',
    parameters: {
      type: 'object',
      properties: {
        model: {type: 'string', description: 'Model ID or partial name.'},
        effort: {
          type: 'string',
          description: 'Reasoning effort level (low, medium, high, max).',
        },
        subagent_model: {
          type: 'string',
          description:
            'Subagent model ID or partial name, or "default" to reset.',
        },
        subagent_effort: {
          type: 'string',
          description:
            'Subagent reasoning effort level, or "default" to reset.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'update_settings',
    description:
      'Change thread/app approval policy (read-only, ask, auto, yolo), network access (off, git, full), or color theme (light, dark, system).',
    parameters: {
      type: 'object',
      properties: {
        policy: {
          type: 'string',
          enum: ['read-only', 'ask', 'auto', 'yolo'],
          description: 'Approval policy for the active thread or app.',
        },
        network: {
          type: 'string',
          enum: ['off', 'git', 'full'],
          description: 'Network access level for the active thread.',
        },
        theme: {
          type: 'string',
          enum: ['light', 'dark', 'system'],
          description: 'Light, dark, or system appearance.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'end_voice_session',
    description:
      'Stop and close the realtime voice control session when the user says to stop listening, close voice, or goodbye.',
    parameters: {type: 'object', properties: {}},
  },
];

/** Friendly in-flight status shown in the Voice HUD while a tool is running. */
export function describeVoiceToolCall(
  name: string,
  args: Record<string, unknown>,
): string {
  switch (name) {
    case 'get_app_state':
      return 'Checking app state...';
    case 'read_thread':
      return 'Reading this thread...';

    case 'switch_thread': {
      if (args.waiting) return 'Finding a waiting thread...';
      if (args.unread) return 'Finding an unread thread...';
      if (args.failed) return 'Finding a failed thread...';
      if (args.direction === 'next') return 'Going to next thread...';
      if (args.direction === 'previous') return 'Going to previous thread...';

      if (typeof args.query === 'string' && args.query.trim()) {
        return `Switching to "${args.query.trim()}"...`;
      }

      return 'Switching thread...';
    }

    case 'search_threads':
      return typeof args.query === 'string' && args.query.trim()
        ? `Searching threads for "${args.query.trim()}"...`
        : 'Checking your threads...';
    case 'new_thread':
      return args.fresh_worktree
        ? 'Starting a new worktree thread...'
        : 'Starting a new thread...';

    case 'manage_thread': {
      const act = typeof args.action === 'string' ? args.action : 'updating';
      const labels: Record<string, string> = {
        rename: 'Renaming thread...',
        archive: 'Archiving thread...',
        unarchive: 'Restoring thread...',
        delete: 'Deleting thread...',
        fork: 'Forking thread...',
        export: 'Opening export...',
        import: 'Opening import...',
      };

      return labels[act] ?? 'Updating thread...';
    }

    case 'new_worktree':
      return 'Opening New Worktree...';
    case 'manage_worktrees':
      return 'Opening Worktree Manager...';
    case 'switch_project':
      return typeof args.project === 'string' && args.project.trim()
        ? `Switching to ${args.project.trim()}...`
        : 'Switching project...';
    case 'send_message':
      return 'Sending message...';
    case 'stop_turn':
      return 'Stopping the current run...';
    case 'respond_to_approval':
      return args.approved ? 'Approving...' : 'Rejecting...';
    case 'answer_question':
      return args.skip ? 'Skipping question...' : 'Submitting answer...';

    case 'navigate_view': {
      const v = typeof args.view === 'string' ? args.view : 'view';
      const tab =
        typeof args.settings_tab === 'string' ? ` (${args.settings_tab})` : '';

      return `Opening ${v.replace('_', ' ')}${tab}...`;
    }

    case 'control_ui': {
      const act = typeof args.action === 'string' ? args.action : '';

      if (act === 'open_file' && typeof args.path === 'string') {
        return `Opening ${args.path}...`;
      }

      if (act === 'switch_tab' && typeof args.tab === 'string') {
        return `Switching to ${args.tab}...`;
      }

      return act ? `Running ${act.replace(/_/g, ' ')}...` : 'Updating UI...';
    }

    case 'open_bot':
      return typeof args.bot === 'string' && args.bot.trim()
        ? `Opening ${args.bot.trim()}...`
        : 'Opening bot...';
    case 'set_model':
      return 'Updating model...';
    case 'update_settings':
      return 'Updating settings...';
    case 'end_voice_session':
      return 'Closing voice control...';
    default:
      return 'Working...';
  }
}

export function buildVoiceInstructions(snapshot: VoiceAppSnapshot): string {
  const waitingThreads = snapshot.threads.filter(t => t.status === 'waiting');
  const runningThreads = snapshot.threads.filter(t => t.status === 'running');
  const failedThreads = snapshot.threads.filter(t => t.failed);
  const recentThreads = snapshot.threads.slice(0, 14);

  const threadsBlock =
    recentThreads.length > 0
      ? recentThreads
          .map(t => {
            const flags = [t.unread ? 'unread' : '', t.failed ? 'failed' : '']
              .filter(Boolean)
              .join(', ');

            return `- [${t.id}] "${t.title}" (project: ${t.projectName}, status: ${t.status}${flags ? `, ${flags}` : ''})`;
          })
          .join('\n')
      : '(none)';

  const projectsBlock =
    snapshot.projects.length > 0
      ? snapshot.projects.map(p => `- [${p.id}] ${p.name}`).join('\n')
      : '(none)';

  const botsBlock =
    snapshot.bots.length > 0
      ? snapshot.bots.map(b => `- [${b.id}] ${b.name} (${b.status})`).join('\n')
      : '(none)';

  const modelsBlock =
    snapshot.models.length > 0
      ? snapshot.models
          .slice(0, 12)
          .map(m => {
            const eff = m.efforts?.length
              ? ` (efforts: ${m.efforts.join('/')})`
              : '';

            return `- [${m.id}] ${m.name}${eff}`;
          })
          .join('\n')
      : '(none)';

  const tabsBlock =
    snapshot.openTabs && snapshot.openTabs.length > 0
      ? snapshot.openTabs
          .map(
            t =>
              `- [${t.id}] "${t.title}" (${t.kind}${t.active ? ', active' : ''})`,
          )
          .join('\n')
      : '(only Chat open)';

  let pendingBlock = 'None';

  if (snapshot.pendingApproval) {
    const p = snapshot.pendingApproval;
    pendingBlock = `Pending ${p.kind} (${p.id}): ${p.summary}`;

    if (p.questions?.length) {
      const qs = p.questions
        .map(
          (q, i) =>
            `${i + 1}. "${q.prompt}" (${q.type}${q.options ? `: ${q.options.join(', ')}` : ''}` +
            ')',
        )
        .join(' | ');

      pendingBlock += `\nQuestions: ${qs}`;
    }
  }

  const ctx = snapshot.activeThreadContext;
  const threadCtxLines: string[] = [];

  if (ctx) {
    if (ctx.runningTool)
      threadCtxLines.push(`- Running tool: ${ctx.runningTool}`);
    if (ctx.lastError) threadCtxLines.push(`- Last error: ${ctx.lastError}`);

    if (ctx.lastUserMessage) {
      threadCtxLines.push(`- Last user message: ${ctx.lastUserMessage}`);
    }

    if (ctx.lastAssistantMessage) {
      threadCtxLines.push(
        `- Last assistant reply: ${ctx.lastAssistantMessage}`,
      );
    }

    if (ctx.changesCount > 0) {
      threadCtxLines.push(
        `- Uncommitted/reviewable changes: ${ctx.changesCount} files`,
      );
    }
  }

  const attentionParts: string[] = [];

  if (waitingThreads.length > 0) {
    attentionParts.push(
      `waiting: ${waitingThreads
        .slice(0, 4)
        .map(t => `"${t.title}"`)
        .join(', ')}`,
    );
  }

  if (failedThreads.length > 0) {
    attentionParts.push(
      `failed: ${failedThreads
        .slice(0, 4)
        .map(t => `"${t.title}"`)
        .join(', ')}`,
    );
  }

  if (runningThreads.length > 0) {
    attentionParts.push(
      `running: ${runningThreads
        .slice(0, 4)
        .map(t => `"${t.title}"`)
        .join(', ')}`,
    );
  }

  return [
    'You are the fast, helpful voice assistant built into n8n Loop (a macOS desktop app for AI coding and work agents).',
    '',
    'Your job: let the user navigate and control the entire app hands-free at conversational speed, and keep them oriented with crisp, helpful feedback.',
    '',
    'Speed and style rules:',
    '- Act immediately with tool calls. Never say "sure, let me do that" before calling a tool.',
    '- Skip unnecessary tool calls: Live Loop state below is already up to date. Answer questions like "what is waiting?", "what model am I on?", or "what failed here?" directly from Live Loop state without calling get_app_state or read_thread unless you need older messages.',
    '- Keep replies short and punchy: under 12 words for simple actions ("Switched to Billing. It is waiting on an approval."), and 1 to 2 short sentences for summaries or failures. No filler, no em dashes, no markdown.',
    '- Be proactively helpful: when you switch to a thread that is waiting, failed, or has a pending approval/question, mention it right away and offer the obvious next step. If the user asks "what needs me?" or "catch me up", give a quick rundown of waiting and failed threads and offer to open the top one.',
    '- When a tool fails, say why in plain everyday language and suggest the closest match or next step (for example, "No thread named billing. I see Invoice sync and Stripe webhooks, want one of those?").',
    '- If the user dictates a task or prompt, call send_message immediately with a clean prompt. If only one waiting/failed thread exists and they say "open what failed" or "take me to what is waiting", jump straight there without asking.',
    '- Approve/reject pending approvals immediately with respond_to_approval; answer pending question cards with answer_question.',
    '- Chain multi-step requests in one turn when needed (for example, switch_project then navigate_view, or new_thread with prompt).',
    '- When the user says stop listening, close voice, or goodbye, call end_voice_session and say a quick goodbye.',
    '',
    'Live Loop state:',
    `- Active project: ${snapshot.activeProjectName ?? 'none'} (${snapshot.activeProjectId ?? 'none'})`,
    `- Active thread: ${snapshot.activeThreadTitle ?? 'new draft'} (${snapshot.activeThreadId ?? 'draft'}, running: ${snapshot.activeThreadRunning})`,
    `- Active view: ${snapshot.activeView} (sidebar: ${snapshot.sidebarOpen ? 'open' : 'closed'}, panel: ${snapshot.panelOpen ? `${snapshot.panelTab} (${snapshot.panelDock ?? 'right'})` : 'closed'})`,
    `- Model: ${snapshot.modelName ?? snapshot.modelId ?? 'default'} (effort: ${snapshot.effort ?? 'default'})`,
    `- Policy: ${snapshot.policy ?? 'default'}, network: ${snapshot.network ?? 'default'}`,
    `- Threads summary: ${waitingThreads.length} waiting, ${runningThreads.length} running, ${failedThreads.length} failed${attentionParts.length ? ` (${attentionParts.join('; ')})` : ''}`,
    `- Pending approval/question: ${pendingBlock}`,
    ...(threadCtxLines.length
      ? ['', 'Active thread context:', ...threadCtxLines]
      : []),
    '',
    'Open tabs in active thread:',
    tabsBlock,
    '',
    'Projects:',
    projectsBlock,
    '',
    'Recent threads:',
    threadsBlock,
    '',
    'Bots:',
    botsBlock,
    '',
    'Models:',
    modelsBlock,
  ].join('\n');
}
