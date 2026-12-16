import {
  botShareFilename,
  formatBotShareJson,
} from '@n8n-loop/protocol/host-api/bot-share';
import type {Bot} from '@n8n-loop/protocol/host-api/bots';
import {CheckIcon, CopyIcon, DownloadIcon, ShieldCheckIcon} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';

import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {notify} from '@/lib/notify';

/** Downloads a text file in the renderer via an object URL. */
function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], {type: 'application/json'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Exports a single bot as portable JSON: copy to clipboard or download a `.loopbot.json` file. */
export function BotShareDialog({
  bot,
  onClose,
}: {
  bot: Bot | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const json = useMemo(() => (bot ? formatBotShareJson(bot) : ''), [bot]);
  const filename = useMemo(
    () => (bot ? botShareFilename(bot.name) : ''),
    [bot],
  );

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [bot?.id]);

  const copyJson = async () => {
    if (!json) return;

    try {
      await navigator.clipboard.writeText(json);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      notify('Could not copy to clipboard.', 'error');
    }
  };

  const downloadJson = () => {
    if (json) downloadTextFile(filename, json);
  };

  return (
    <Dialog
      open={bot !== null}
      onOpenChange={open => {
        if (!open) {
          setCopied(false);
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-lg">
        {bot && !json ? (
          <DialogHeader>
            <DialogTitle>Can’t share {bot.name}</DialogTitle>
            <DialogDescription>
              This bot has settings that the share format doesn’t support.
              Review its settings, routines and triggers before trying again.
            </DialogDescription>
          </DialogHeader>
        ) : (
          bot && (
            <>
              <DialogHeader>
                <DialogTitle>Share {bot.name}</DialogTitle>
                <DialogDescription>
                  Copy the JSON or save a file so someone else can import this
                  bot&apos;s setup.
                </DialogDescription>
              </DialogHeader>

              <div className="flex items-start gap-2.5 rounded-(--radius-card) border border-hairline-soft bg-surface-card px-3.5 py-2.5 type-small text-muted-ink">
                <ShieldCheckIcon
                  size={15}
                  className="mt-0.5 shrink-0 text-muted-soft"
                />
                <span>
                  Folders, rules, approval policy, chat history and memory are
                  excluded. Check job and prompt text for private details before
                  sharing.
                </span>
              </div>

              <pre
                aria-label="Bot share JSON"
                className="max-h-60 overflow-auto rounded-(--radius-card) border border-hairline-soft bg-surface-card p-3 type-code text-[11px] leading-relaxed text-body select-all"
              >
                {json}
              </pre>

              <DialogFooter>
                <Button variant="outline" onClick={downloadJson}>
                  <DownloadIcon size={13} />
                  Download .json
                </Button>
                <Button onClick={() => void copyJson()}>
                  {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                  {copied ? 'Copied' : 'Copy JSON'}
                </Button>
              </DialogFooter>
            </>
          )
        )}
      </DialogContent>
    </Dialog>
  );
}
