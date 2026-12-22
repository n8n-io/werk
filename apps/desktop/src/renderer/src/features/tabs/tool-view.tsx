import type {ToolTab} from '@n8n-werk/protocol/host-api/types';
import {RotateCcwIcon} from 'lucide-react';

import {Button} from '@/components/ui/button';
import {TerminalView} from '@/features/terminal';

/**
 * What one of the checkout's tool tabs shows, by kind. Every tab stays mounted while its checkout is open, so
 * switching between tabs and the conversation keeps each one's scrollback and state; only one in front of its pane
 * is visible.
 */
export function ToolView({
  tab,
  active,
  focused,
  onRestart,
}: {
  tab: ToolTab;
  /** In front of its pane. */
  active: boolean;
  /** It has the keyboard too. */
  focused: boolean;
  onRestart: () => void;
}) {
  switch (tab.kind) {
    case 'terminal':
      return (
        <>
          {/* Keyed by shell, so a restart gets a fresh screen. */}
          <TerminalView
            key={tab.terminalId}
            id={tab.terminalId}
            active={active}
            focused={focused}
          />
          {tab.exited && (
            <Button
              variant="outline"
              size="sm"
              className="absolute right-4 bottom-4 gap-1.5"
              onClick={onRestart}
            >
              <RotateCcwIcon size={13} />
              Restart shell
            </Button>
          )}
        </>
      );
  }
}
