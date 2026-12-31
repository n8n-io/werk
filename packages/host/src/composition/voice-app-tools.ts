import {appTools, type Tool} from '@n8n-werk/core';
import {mcpAppTool} from '@n8n-werk/mcp';
import {
  type AppProposal,
  ApprovalPolicy,
  describeProposal,
} from '@n8n-werk/protocol';
import type {
  VoiceAppToolInput,
  VoiceAppToolResult,
} from '@n8n-werk/protocol/host-api/ipc';
import {
  modActionNeeds,
  modActionSaid,
} from '@n8n-werk/protocol/host-api/voice-mods';

import type {AppContext} from '../app-context';
import {boardToolProvider} from '../board/board-tool';
import {botSettingsTools} from '../bots/bot-settings-tool';
import {projectsEnabled} from '../issues/projects-flag';
import {threadStarterHost} from '../threads/thread-starter';
import {threadWorktreeHost} from '../worktrees/thread-move';
import {threadWorkspaceHost} from '../worktrees/thread-workspace';
import {botSettingsDeps} from './tools';

type RunContext = Parameters<Tool['run']>[1];
type PolicyContext = Parameters<NonNullable<Tool['policy']['approval']>>[1];

/** Signing in goes on in the browser for minutes, so the answer comes once the page had time to open or fail. */
const SIGN_IN_OPENS_MS = 4000;

/** These tools change the app through the host. None of them reaches for files or commands. */
const NO_SANDBOX = new Proxy(
  {},
  {
    get() {
      throw new Error('An app tool has no sandbox when voice runs it.');
    },
  },
) as RunContext['sandbox'] & PolicyContext['workspace'];

/**
 * Speech is easily misheard, so a change that is hard to undo, runs something new or lets more happen without asking
 * waits for a yes. The user asked for the rest in so many words.
 */
function needsYes(p: AppProposal): boolean {
  switch (p.domain) {
    case 'mcp':
      return (
        // A service from the catalog is one we know. Any other command or address could be anything.
        p.request.type === 'mcp.save' && !p.catalog
      );

    case 'settings':
      return p.request.type.startsWith('settings.remove');

    case 'bot':
      return Boolean(p.sensitive);

    case 'workspace':
      return Boolean(
        p.update?.scripts ||
        p.update?.hooks ||
        p.update?.sources ||
        p.update?.cloudSecretFiles,
      );

    case 'board':
      return p.action === 'remove';

    case 'thread':
    case 'worktree':
      return false;

    default:
      return true;
  }
}

/**
 * What takes the user's own hand, since a misheard word is not enough: what can't be brought back, such as a key, and
 * letting an agent ask less than it does.
 */
function byHand(p: AppProposal, bots: AppContext['bots']): boolean {
  switch (p.domain) {
    case 'settings':
      return (
        p.request.type === 'settings.removeCredential' ||
        p.request.type === 'settings.addRule' ||
        ('policy' in p.request && p.request.policy === 'yolo')
      );

    case 'mcp':
      return p.request.type === 'mcp.remove' || p.request.type === 'mcp.trust';

    case 'bot': {
      const before =
        p.action === 'update'
          ? bots.all().find(b => b.id === p.botId)?.policy
          : undefined;

      const order = ApprovalPolicy.options;

      return order.indexOf(p.input.policy) > order.indexOf(before ?? 'ask');
    }

    default:
      return false;
  }
}

/** The tools a thread's agent changes the app with, for the user to use by voice from that thread. */
function voiceAppTools(
  ctx: AppContext,
  threadId: string | null,
): Record<string, Tool> {
  const thread = threadId ? ctx.store.thread(threadId) : undefined;
  const isBot = Boolean(thread && ctx.bots.ofThread(thread.id));
  const workspace =
    thread && !ctx.isCloudThread(thread.id)
      ? ctx.mcpProject(thread.workspaceId, thread.id)
      : undefined;

  const board =
    thread && ctx.settings.featureFlag('board')
      ? boardToolProvider(ctx, thread.id).tools.werk_board
      : undefined;

  const {deferred} = appTools({
    ...(ctx.mcpService && {
      mcp: mcpAppTool({
        service: ctx.mcpService,
        workspace,
        onChanged: () => ctx.threads.invalidateAll(),
      }),
    }),
    settings: {host: ctx.settingsHost, threadId: thread?.id ?? null},
    // The user speaks here, also in a bot's conversation, so it is never the bot changing itself.
    bots: botSettingsTools(
      botSettingsDeps(ctx, thread?.id ?? null, {self: false}),
    ).tools.werk_bots,
    ...(thread && {threads: threadStarterHost(ctx, thread.id)}),
    ...(thread &&
      !isBot && {
        worktree: threadWorktreeHost(ctx, thread.id),
        workspace: threadWorkspaceHost(ctx, thread.id),
      }),
    ...(board && {board}),
    projects: projectsEnabled(ctx),
  });

  return {...deferred?.[0]?.tools, ...modTools(ctx, threadId)};
}

/** What the mods give the agent of this thread, by `mod:<id>/<tool>`. A mod's tool works on a thread, so without one there are none. */
function modTools(
  ctx: AppContext,
  threadId: string | null,
): Record<string, Tool> {
  const thread = threadId ? ctx.store.thread(threadId) : undefined;

  if (
    !thread ||
    ctx.isCloudThread(thread.id) ||
    !ctx.settings.featureFlag('mods')
  ) {
    return {};
  }

  const namespaces = ctx.mods.toolNamespaces({
    threadId: thread.id,
    workspaceId: thread.workspaceId,
    isBot: Boolean(ctx.bots.ofThread(thread.id)),
  });

  return Object.fromEntries(
    namespaces.flatMap(({name: mod, tools}) =>
      Object.entries(tools).map(([name, tool]) => [`${mod}/${name}`, tool]),
    ),
  );
}

/** Runs one of those tools as the user asked for it out loud. What needs a yes, or the user's own hands, says so and changes nothing. */
export async function runVoiceAppTool(
  ctx: AppContext,
  {tool: name, input: raw, threadId, confirmed}: VoiceAppToolInput,
): Promise<VoiceAppToolResult> {
  const tools = voiceAppTools(ctx, threadId);
  const tool = tools[name];

  if (!tool) {
    return {
      status: 'failed',
      summary: `${name} is not available here`,
      output: `Available: ${Object.keys(tools).join(', ')}.`,
    };
  }

  const parsed = tool.spec.parse(raw);

  if (!parsed.ok) {
    return {
      status: 'failed',
      summary: 'That input is not right',
      output: parsed.error.slice(0, 2000),
    };
  }

  const {input} = parsed;
  const signal = new AbortController().signal;

  const run: RunContext = {
    sandbox: NO_SANDBOX,
    signal,
    onOutput: () => {},
  };

  try {
    const gate = await tool.policy.approval?.(input, {
      policy: 'ask',
      workspace: NO_SANDBOX,
      signal,
    });

    let signingIn = false;

    if (gate && !gate.refusal && name.startsWith('mod:')) {
      const [id = '', action = ''] = name.slice('mod:'.length).split('/');
      const needs = gate.readOnly ? null : modActionNeeds(action, input);
      const mod = ctx.mods.view().mods.find(m => m.id === id)?.name ?? id;
      const what = modActionSaid(mod, action, input);

      if (needs === 'user') return {status: 'user', what};
      if (needs === 'ask' && !confirmed) return {status: 'ask', what};
      run.approved = gate.action;
    } else if (gate) {
      if (gate.refusal || gate.action.kind !== 'app') {
        return {
          status: 'failed',
          summary: 'That is not allowed',
          output: gate.refusal ?? '',
        };
      }

      const {proposal} = gate.action;
      const what = describeProposal(proposal).slice(0, 300);

      signingIn =
        proposal.domain === 'mcp' && proposal.request.type === 'mcp.signIn';

      // Asking to sign in is what the card's button does. A key or a secret is never said out loud.
      if (gate.needsUser && !signingIn) return {status: 'user', what};
      if (byHand(proposal, ctx.bots)) return {status: 'user', what};
      if (needsYes(proposal) && !confirmed) return {status: 'ask', what};
      run.approved = gate.action;
    }

    const work = tool.run(input, run);

    const result = signingIn
      ? await Promise.race([
          work,
          new Promise<null>(resolve => {
            setTimeout(() => resolve(null), SIGN_IN_OPENS_MS).unref();
          }),
        ])
      : await work;

    if (!result) {
      work.catch(() => {});

      return {
        status: 'done',
        summary: 'The sign-in page is open in the browser',
        output: 'It connects once the user finishes signing in there.',
      };
    }

    return {
      status: result.ok ? 'done' : 'failed',
      summary: result.summary.slice(0, 300),
      // What a mod answers is often data for a script to pick from, so that arrives whole. Mods have their own limit.
      output: name.startsWith('mod:')
        ? result.output
        : result.output.slice(0, 6000),
    };
  } catch (err) {
    return {
      status: 'failed',
      summary: 'It did not work',
      output: (err instanceof Error ? err.message : String(err)).slice(0, 2000),
    };
  }
}
