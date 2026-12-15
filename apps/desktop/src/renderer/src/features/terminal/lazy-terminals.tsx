import {deferred} from '@/lib/deferred';
import {loadTerminalDefaults} from '@/lib/terminal-defaults';

export const CommandTerminal = deferred(
  () => import('./command-terminal').then(m => m.CommandTerminal),
  () => <div className="h-10 w-full" />,
);

export const TerminalView = deferred(async () => {
  // Measure the final font before the shell draws its first prompt.
  const [view] = await Promise.all([
    import('./terminal-view'),
    loadTerminalDefaults(),
  ]);

  return view.TerminalView;
});
