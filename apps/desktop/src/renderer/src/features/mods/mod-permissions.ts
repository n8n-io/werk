import type {
  ModNewAsks,
  ModNotShown,
  ModPermission,
  ModView,
} from '@n8n-werk/protocol/host-api/mods';

/** Each permission as something a mod does. */
export const PERMISSION_LABELS: Record<ModPermission, string> = {
  'threads.events': 'Watch thread activity',
  'threads.deliver': 'Send messages into bot threads',
  'threads.draft': 'Open a new thread with a prompt filled in',
  'threads.create': 'Create and embed native Werk threads owned by this mod',
  'threads.prompt': 'Add dynamic context to threads',
  'threads.approvals': 'Answer approval prompts',
  'threads.attachments': 'Save and read thread attachments',
  'agent.tools': 'Register tools that agents can call in threads and bots',
  'bots.read': 'See your bots',
  'bots.events': 'React when bots change',
  'bots.prompt': 'Add instructions to bots',
  'bots.triggers': 'Emit custom events that bots can subscribe to',
  'ui.slots': 'Add panels, pages, badges, and commands to n8n Werk',
  'app.control':
    'Run app actions when you press its controls, such as opening a thread or splitting a pane',
  'browser.open':
    'Open local URLs in your signed-in Werk browser without another prompt',
  'workspace.read': 'Read workspace and thread metadata',
  'mcp.read': 'Read data from connected MCP apps',
  'mcp.write': 'Run write actions on connected MCP apps (with your approval)',
  'tasks.read': 'Read your tasks across connected sources',
  'tasks.write': 'Create, update, and link tasks to threads',
  network: 'Connect to the internet',
  'window.control':
    'See and control the whole window, including approving what the agent asks',
};

/** What a mod newly asks for, one line each. */
export function newAskLines({permissions, apps}: ModNewAsks): string[] {
  return [
    ...permissions.map(perm => PERMISSION_LABELS[perm] ?? perm),
    ...apps.map(({server, tools, write, matches}) => {
      const which = {
        one: `An app with “${server}” in its name`,
        all: `Every app with “${server}” in its name`,
      };

      const app =
        server === '*'
          ? 'Any connected app'
          : matches
            ? which[matches]
            : server;

      const what = tools.includes('*') ? 'all tools' : tools.join(', ');

      return `${app}: ${what}${write ? ', also to change things' : ''}`;
    }),
  ];
}

/** A file, folder or link that isn't shown, as its line in the list of those. */
export function notShownWords({path, files, leadsTo}: ModNotShown): string {
  const count = `${files.toLocaleString('en')} file${files === 1 ? '' : 's'}`;
  if (!path) return `and ${count} more`;
  if (leadsTo) return `${path} → ${leadsTo} (changes there aren’t noticed)`;

  return path.endsWith('/') ? `${path} (${count})` : path;
}

/** Why a mod waits for the user: under its name in the list, and at the top of its page. */
export function reviewWords(mod: ModView): {
  row: string;
  title: string;
  detail: string;
} {
  if (mod.newAsks)
    return {
      row: 'Asks for something new. Review it to run it again.',
      title: 'It asks for something new',
      detail: 'It changed, and stopped until you agree. It now also wants to:',
    };

  const shared = mod.scope === 'workspace';
  const place = mod.workspaceName ?? 'this workspace';

  if (mod.review?.changed)
    return {
      row: 'Changed since you approved it. Review it to run it again.',
      title: 'It changed since you approved it',
      detail: shared
        ? `It stopped until you approve what it is now. It is shared in ${place}.`
        : 'It stopped until you approve what it is now. You, an agent or another mod may have changed it.',
    };

  if (shared)
    return {
      row: `Shared in ${place}. Review it to turn it on.`,
      title: `Shared in ${place}`,
      detail: 'It stays off until you approve it. Check what it can do first.',
    };

  return {
    row: 'New in your mods folder. Review it to turn it on.',
    title: 'New in your mods folder',
    detail:
      'It stays off until you approve it. You, an agent or another mod may have put it there.',
  };
}
