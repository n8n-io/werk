import {deferred} from '@/lib/deferred';

export const CommandTerminal = deferred(
  () => import('./command-terminal').then(m => m.CommandTerminal),
  () => <div className="h-10 w-full" />,
);

export const TerminalView = deferred(() =>
  import('./terminal-view').then(m => m.TerminalView),
);
