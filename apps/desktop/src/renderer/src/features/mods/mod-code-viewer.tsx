import type {ModFile} from '@n8n-loop/protocol/host-api/mods';
import {CheckIcon, CopyIcon} from 'lucide-react';
import {useState} from 'react';

import {cn} from '@/lib/utils';

export function ModCodeViewer({
  files,
  className,
}: {
  files: readonly ModFile[];
  className?: string;
}) {
  const [active, setActive] = useState(0);
  const [copied, setCopied] = useState(false);

  if (files.length === 0) {
    return (
      <p className="py-6 text-center type-caption text-muted-ink">
        No readable source files in this mod folder.
      </p>
    );
  }

  const current = files[Math.min(active, files.length - 1)]!;

  async function copy() {
    try {
      await navigator.clipboard.writeText(current.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      // Clipboard unavailable.
    }
  }

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden rounded-lg border border-hairline-soft bg-code-bg',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 border-b border-hairline-soft bg-surface-soft/50 px-2">
        <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
          {files.map((file, i) => (
            <button
              key={file.name}
              type="button"
              onClick={() => setActive(i)}
              className={cn(
                'relative shrink-0 px-2 py-1.5 font-mono text-[11px] transition-colors',
                i === active
                  ? 'font-medium text-ink after:absolute after:inset-x-1.5 after:bottom-0 after:h-[1.5px] after:bg-ink'
                  : 'text-muted-ink hover:text-ink',
              )}
            >
              {file.name}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => void copy()}
          className="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-ink transition-colors hover:bg-surface-hover hover:text-ink"
          title="Copy file contents"
        >
          {copied ? (
            <>
              <CheckIcon size={11} className="text-ok-ink" />
              Copied
            </>
          ) : (
            <>
              <CopyIcon size={11} />
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="max-h-[420px] overflow-auto p-3 font-mono text-[11.5px] leading-[1.55] text-ink">
        <code>{current.content}</code>
      </pre>
    </div>
  );
}
