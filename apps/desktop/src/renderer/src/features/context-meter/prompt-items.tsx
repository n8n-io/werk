import {CheckIcon, ChevronRightIcon, CopyIcon} from 'lucide-react';
import {type ReactElement, type ReactNode, useRef, useState} from 'react';

import {CodeBlock, CodePre} from '@/components/code-block';
import {Markdown} from '@/components/markdown';
import {ScriptResult, ScriptSummary} from '@/features/transcript/script-result';
import {cn} from '@/lib/utils';

import {friendlyToolLabel, type PromptItemData} from './prompt-item-model';

const SHOWN_CHARS = 20_000;
const CAP_LINES = 14;

function lineCount(text: string): number {
  if (!text) return 0;

  return (text.match(/\n/g)?.length ?? 0) + (text.endsWith('\n') ? 0 : 1);
}

function tryParseJson(text: string): {ok: true; value: unknown} | {ok: false} {
  const t = text.trim();

  if (
    !(
      (t.startsWith('{') && t.endsWith('}')) ||
      (t.startsWith('[') && t.endsWith(']'))
    )
  ) {
    return {ok: false};
  }

  try {
    return {ok: true, value: JSON.parse(t)};
  } catch {
    return {ok: false};
  }
}

function Capped({
  lines,
  bgClass = 'bg-code-bg',
  fadeClass = 'to-code-bg',
  children,
}: {
  lines: number;
  bgClass?: string;
  fadeClass?: string;
  children: ReactNode;
}): ReactElement {
  const [all, setAll] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const overflows = lines > CAP_LINES;
  const capped = overflows && !all;
  const scrollable = overflows && all;

  return (
    <div className={bgClass}>
      <div
        ref={bodyRef}
        className={cn(
          'relative',
          capped && 'max-h-[256px] overflow-hidden',
          scrollable && 'max-h-[400px] overflow-y-auto',
        )}
      >
        {children}
        {capped && (
          <div
            className={cn(
              'pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-linear-to-b from-transparent',
              fadeClass,
            )}
          />
        )}
      </div>
      {overflows && (
        <button
          type="button"
          onClick={() => {
            setAll(prev => {
              if (prev && bodyRef.current) bodyRef.current.scrollTop = 0;

              return !prev;
            });
          }}
          className={cn(
            'w-full cursor-pointer px-3.5 py-1.5 text-left text-[11.5px] text-muted-soft transition-colors hover:text-ink',
            scrollable && 'border-t border-hairline/70',
          )}
        >
          {scrollable ? 'Show less' : `Show all ${lines} lines`}
        </button>
      )}
    </div>
  );
}

const BLOCK_RE = /<(context|system_reminder)>\n([\s\S]*?)<\/\1>/g;

function UserMessageBody({text}: {text: string}): ReactElement {
  const blocks: {tag: string; content: string}[] = [];
  const typed = text
    .replace(BLOCK_RE, (_, tag: string, content: string) => {
      blocks.push({tag, content: content.trim()});

      return '';
    })
    .trim();

  const [openBlock, setOpenBlock] = useState<Record<number, boolean>>({});

  return (
    <div className="divide-y divide-hairline-soft">
      {blocks.map((b, i) => {
        const open = Boolean(openBlock[i]);

        return (
          <div key={i}>
            <button
              type="button"
              onClick={() => setOpenBlock(s => ({...s, [i]: !s[i]}))}
              className="flex w-full cursor-pointer items-center gap-2 bg-surface-soft/40 px-3.5 py-2 text-left text-[11.5px] text-muted-ink transition-colors hover:bg-floor-hover"
            >
              <ChevronRightIcon
                size={12}
                className={cn(
                  'shrink-0 text-muted-soft transition-transform',
                  open && 'rotate-90',
                )}
              />
              <span>
                {b.tag === 'context' ? 'Workspace context' : 'System reminder'}
              </span>
              <span className="ml-auto font-mono text-[11px] text-muted-soft tabular-nums">
                {lineCount(b.content)} lines
              </span>
            </button>
            {open && (
              <Capped lines={lineCount(b.content)}>
                <CodePre className="max-h-none overflow-visible rounded-none border-0 bg-transparent px-3.5 py-2.5 text-[11.5px]">
                  {b.content.slice(0, SHOWN_CHARS)}
                </CodePre>
              </Capped>
            )}
          </div>
        );
      })}
      {typed && (
        <div className="px-3.5 py-3 text-[13px] leading-relaxed text-ink">
          <Markdown text={typed.slice(0, SHOWN_CHARS)} />
        </div>
      )}
    </div>
  );
}

/** Inline summary shown on the right of a collapsed row (exact ScriptSummary from thread view). */
export function PromptItemInlineMeta({
  item,
}: {
  item: PromptItemData;
}): ReactElement | null {
  if (item.kind === 'tool-step' && item.toolItem?.tool === 'run_script') {
    return <ScriptSummary item={item.toolItem} />;
  }

  return null;
}

/** Expanded body for a prompt item — uses the real ScriptResult for run_script steps. */
export function PromptItemBody({item}: {item: PromptItemData}): ReactElement {
  const [showRaw, setShowRaw] = useState(false);
  const [copied, setCopied] = useState(false);

  // For run_script tool steps, render the REAL ScriptResult component directly!
  if (item.kind === 'tool-step' && item.toolItem?.tool === 'run_script') {
    return (
      <div>
        {item.assistantText && (
          <div className="px-2 pt-1.5 pb-0.5 text-[12.5px] leading-relaxed text-muted-ink">
            <Markdown text={item.assistantText} />
          </div>
        )}
        <ScriptResult item={item.toolItem} label={friendlyToolLabel} />
      </div>
    );
  }

  const rawIsJson = tryParseJson(item.raw).ok;
  const outputText =
    item.kind === 'tool-step' && item.toolItem
      ? item.toolItem.output || JSON.stringify(item.toolItem.input, null, 2)
      : item.raw;

  const outputJson = tryParseJson(outputText);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(item.raw);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="mt-1.5 mb-1 overflow-hidden rounded-(--radius-card) border border-hairline bg-surface text-[12px] text-ink">
      {showRaw ? (
        <Capped lines={lineCount(item.raw)}>
          {rawIsJson ? (
            <CodeBlock
              language="json"
              code={item.raw.slice(0, SHOWN_CHARS)}
              wrap
              className="max-h-none overflow-visible rounded-none border-0 bg-transparent px-3.5 py-2.5"
            />
          ) : (
            <CodePre className="max-h-none overflow-visible rounded-none border-0 bg-transparent px-3.5 py-2.5 text-[11.5px]">
              {item.raw.slice(0, SHOWN_CHARS)}
            </CodePre>
          )}
        </Capped>
      ) : item.kind === 'user' ? (
        <UserMessageBody text={item.raw} />
      ) : item.kind === 'assistant-reply' ? (
        <div className="px-3.5 py-3 text-[13px] leading-relaxed text-ink">
          <Markdown text={item.raw.slice(0, SHOWN_CHARS)} />
        </div>
      ) : item.kind === 'system' || item.kind === 'memory' ? (
        <Capped
          lines={lineCount(item.raw)}
          bgClass="bg-surface"
          fadeClass="to-surface"
        >
          <div className="px-3.5 py-3 text-[12.5px] leading-relaxed text-ink">
            <Markdown text={item.raw.slice(0, SHOWN_CHARS)} />
          </div>
        </Capped>
      ) : item.kind === 'tool-def' && item.toolDef?.description ? (
        <Capped
          lines={lineCount(item.toolDef.description)}
          bgClass="bg-surface"
          fadeClass="to-surface"
        >
          <div className="px-3.5 py-3 text-[12.5px] leading-relaxed text-body-strong">
            <Markdown text={item.toolDef.description} />
          </div>
        </Capped>
      ) : outputJson.ok ? (
        <Capped lines={lineCount(JSON.stringify(outputJson.value, null, 2))}>
          <CodeBlock
            language="json"
            code={JSON.stringify(outputJson.value, null, 2).slice(
              0,
              SHOWN_CHARS,
            )}
            wrap
            className="max-h-none overflow-visible rounded-none border-0 bg-transparent px-3.5 py-2.5"
          />
        </Capped>
      ) : (
        <Capped lines={lineCount(outputText)}>
          <CodePre className="max-h-none overflow-visible rounded-none border-0 bg-transparent px-3.5 py-2.5 text-[11.5px]">
            {outputText.slice(0, SHOWN_CHARS)}
          </CodePre>
        </Capped>
      )}

      <div className="flex items-center gap-3 border-t border-hairline px-3 py-1.5 text-[11px] text-muted-soft">
        <span className="flex-1 truncate">
          {item.kind === 'tool-step' && item.toolItem
            ? item.toolItem.tool
            : item.label}
        </span>
        <button
          type="button"
          onClick={handleCopy}
          className="inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-ink"
        >
          {copied ? <CheckIcon size={11} /> : <CopyIcon size={11} />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
        <button
          type="button"
          aria-pressed={showRaw}
          onClick={() => setShowRaw(v => !v)}
          className={cn(
            'cursor-pointer transition-colors hover:text-ink',
            showRaw && 'text-ink',
          )}
        >
          {showRaw ? 'Formatted' : 'Raw'}
        </button>
      </div>
    </div>
  );
}
