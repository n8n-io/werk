import {Terminal} from '@xterm/xterm';

import '@xterm/xterm/css/xterm.css';
import {type ReactElement, useEffect, useRef} from 'react';

import {installTerminalRendering} from '@/features/terminal/terminal-rendering';
import {terminalOptions} from '@/features/terminal/xterm-style';
import {subscribeTerminalSettings} from '@/lib/terminal-settings';
import {subscribeTheme} from '@/lib/theme';

const PROMPT = '\x1b[34m~/Projects/loop \x1b[32m\ue0a0 main \x1b[35m❯\x1b[0m ';

/** Show the terminal font and colors without starting a shell. */
export function TerminalSample(): ReactElement {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let sample: Terminal;
    let rendering: ReturnType<typeof installTerminalRendering>;

    const render = () => {
      rendering?.dispose();
      sample?.dispose();
      const options = terminalOptions();
      sample = new Terminal({
        ...options,
        cols: 36,
        rows: 3,
        scrollback: 0,
        disableStdin: true,
        cursorInactiveStyle: options.cursorStyle,
      });

      sample.open(el);
      rendering = installTerminalRendering(sample, el, true);
      // Enter the alternate screen to show the cursor without taking keyboard focus.
      sample.write(
        `\x1b[?1049h${PROMPT}pnpm test\r\n\x1b[32m✓\x1b[0m 12 tests passed    => !==\r\n${PROMPT}`,
      );
    };

    render();
    const offSettings = subscribeTerminalSettings(render);
    const offTheme = subscribeTheme(render);

    return () => {
      offTheme();
      offSettings();
      rendering.dispose();
      sample.dispose();
    };
  }, []);

  return (
    <div className="py-4">
      <div
        inert
        ref={host}
        className="overflow-x-auto rounded-[6px] border border-hairline px-4 py-3"
      />
    </div>
  );
}
