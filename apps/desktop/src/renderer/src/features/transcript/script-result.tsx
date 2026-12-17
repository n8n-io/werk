import type {ScriptStep, ToolFileEdit} from '@n8n-loop/protocol';
import {type ReactElement, useEffect, useState} from 'react';

import {CodeBlock, CodePre} from '@/components/code-block';
import {languageFor} from '@/components/code-languages';
import {FileTree} from '@/components/file-tree';
import {ChevronRightIcon, InfoIcon} from '@/components/icons';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {useArtifacts} from '@/features/artifacts/context';
import {ChangeCard} from '@/features/changes/change-card';
import {WithSplitMenu} from '@/features/panes';
import {host} from '@/lib/host';
import {moveTabFocus} from '@/lib/tab-keys';
import {cn} from '@/lib/utils';

import type {Item} from './transcript-reducer';

type ScriptItem = Extract<Item, {kind: 'tool'}>;

const FILE_TOOLS = new Set([
  'read_file',
  'edit_file',
  'multi_edit',
  'write_file',
]);

function parseOutput(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function parseJsonString(
  text: string,
): {ok: true; value: unknown} | {ok: false} {
  const trimmed = text.trim();

  if (
    !(
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    )
  ) {
    return {ok: false};
  }

  try {
    return {ok: true, value: JSON.parse(trimmed)};
  } catch {
    return {ok: false};
  }
}

function formatRawView(data: unknown): {isJson: boolean; text: string} {
  if (typeof data !== 'string') {
    return {isJson: true, text: JSON.stringify(data, null, 2)};
  }

  const parsed = parseJsonString(data);

  return parsed.ok
    ? {isJson: true, text: JSON.stringify(parsed.value, null, 2)}
    : {isJson: false, text: data};
}

function print(value: unknown) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

function count(n: number, unit: string) {
  const suffix = unit === 'match' ? 'es' : 's';

  return n + ' ' + unit + (n === 1 ? '' : suffix);
}

function lineCount(text: string): number {
  if (!text) return 0;

  return (text.match(/\n/g)?.length ?? 0) + (text.endsWith('\n') ? 0 : 1);
}

function stepStatus(step: ScriptStep) {
  if (step.status === 'running') return 'Unfinished';
  if (step.exitCode !== undefined) return 'Exit ' + step.exitCode;
  if (step.status === 'error') return 'Failed';

  if (step.count !== undefined) {
    const units: Record<string, string> = {search: 'match', read_file: 'line'};

    return count(step.count, units[step.tool] ?? 'file');
  }

  return 'Done';
}

function stepStatusTone(step: ScriptStep, softExit: boolean): string {
  if (step.status !== 'error') return 'text-muted-soft';

  return softExit ? 'text-warning-ink' : 'text-danger';
}

function returnSummary(value: unknown): string {
  if (typeof value === 'string') {
    const json = parseJsonString(value);
    if (json.ok) return returnSummary(json.value);
    const lines = lineCount(value);

    return lines > 1 ? count(lines, 'line') : value.slice(0, 60);
  }

  if (Array.isArray(value)) return count(value.length, 'item');

  if (value && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);

    return keys.length <= 3 ? keys.join(', ') : count(keys.length, 'field');
  }

  return String(value);
}

function fieldMeta(value: unknown): string | null {
  if (typeof value === 'string') {
    const json = parseJsonString(value);
    if (json.ok) return fieldMeta(json.value) ?? 'JSON';
    const lines = lineCount(value);

    return lines > 1 ? count(lines, 'line') : null;
  }

  if (Array.isArray(value)) return count(value.length, 'item');

  if (value && typeof value === 'object') {
    return count(Object.keys(value as Record<string, unknown>).length, 'key');
  }

  return null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isShortPrimitive(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'number' || typeof value === 'boolean') return true;

  if (typeof value === 'string') {
    return (
      !value.includes('\n') && value.length <= 80 && !parseJsonString(value).ok
    );
  }

  return false;
}

function inferFieldLanguage(
  key: string,
  steps: ScriptStep[],
): string | undefined {
  const fromKey = languageFor(key);
  if (fromKey) return fromKey;

  const normKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!normKey) return undefined;

  for (const step of steps) {
    if (step.tool !== 'read_file' || !step.subject) continue;
    const base = step.subject.split('/').pop() ?? '';
    const stem = base
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');

    if (stem && (normKey.includes(stem) || stem.includes(normKey))) {
      return languageFor(step.subject);
    }
  }

  return undefined;
}

function FormattedValue({
  value,
  language,
  className,
}: {
  value: unknown;
  language?: string;
  className?: string;
}): ReactElement {
  if (typeof value === 'string') {
    const json = parseJsonString(value);

    if (json.ok) {
      return (
        <CodeBlock
          language="json"
          code={JSON.stringify(json.value, null, 2)}
          wrap
          className={cn('max-h-[320px] rounded-none border-0', className)}
        />
      );
    }

    if (language) {
      return (
        <CodeBlock
          language={language}
          code={value}
          wrap
          className={cn('max-h-[320px] rounded-none border-0', className)}
        />
      );
    }

    if (value.includes('\n') || value.length > 80) {
      return (
        <CodePre
          className={cn('max-h-[320px] rounded-none border-0', className)}
        >
          {value}
        </CodePre>
      );
    }

    return (
      <div
        className={cn(
          'bg-code-bg px-3.5 py-2.5 font-mono text-[12px] text-ink [overflow-wrap:anywhere]',
          className,
        )}
      >
        {value}
      </div>
    );
  }

  if (value !== null && typeof value === 'object') {
    return (
      <CodeBlock
        language="json"
        code={JSON.stringify(value, null, 2)}
        wrap
        className={cn('max-h-[320px] rounded-none border-0', className)}
      />
    );
  }

  return (
    <div
      className={cn(
        'bg-code-bg px-3.5 py-2.5 font-mono text-[12px] text-ink',
        className,
      )}
    >
      {String(value)}
    </div>
  );
}

function ReadableValue({
  value,
  steps,
  topBorder = true,
}: {
  value: unknown;
  steps: ScriptStep[];
  topBorder?: boolean;
}): ReactElement {
  const entries = isPlainObject(value) ? Object.entries(value) : null;
  const [selectedKey, setSelectedKey] = useState<string>(
    () => entries?.[0]?.[0] ?? '',
  );

  if (entries && entries.length > 0) {
    if (entries.every(([, v]) => isShortPrimitive(v))) {
      return (
        <div
          className={cn(
            'space-y-1 bg-code-bg px-3.5 py-2.5 font-mono text-[11.5px]',
            topBorder && 'border-t border-hairline-soft',
          )}
        >
          {entries.map(([k, v]) => (
            <div key={k} className="flex items-baseline gap-3">
              <span className="shrink-0 text-muted-soft">{k}</span>
              <span className="min-w-0 text-ink [overflow-wrap:anywhere]">
                {String(v)}
              </span>
            </div>
          ))}
        </div>
      );
    }

    if (entries.length >= 2) {
      const activeEntry =
        entries.find(([k]) => k === selectedKey) ?? entries[0];

      if (activeEntry) {
        const [activeKey, activeValue] = activeEntry;
        const meta = fieldMeta(activeValue);
        const lang = inferFieldLanguage(activeKey, steps);

        return (
          <div className={cn(topBorder && 'border-t border-hairline-soft')}>
            <div
              role="tablist"
              tabIndex={-1}
              aria-label="Result fields"
              onKeyDown={moveTabFocus}
              className="flex items-center gap-1 overflow-x-auto bg-surface-soft/50 px-2.5 py-1.5"
            >
              {entries.map(([k]) => {
                const active = k === activeKey;

                return (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    tabIndex={active ? 0 : -1}
                    aria-selected={active}
                    onClick={() => setSelectedKey(k)}
                    className={cn(
                      'shrink-0 cursor-pointer rounded-(--radius-sm) px-2 py-0.5 font-mono text-[11.5px] transition-colors',
                      active
                        ? 'bg-selected font-medium text-on-selected'
                        : 'text-muted-soft hover:bg-floor-hover hover:text-ink',
                    )}
                  >
                    {k}
                  </button>
                );
              })}
              {meta && (
                <span className="ml-auto shrink-0 pl-2 font-mono text-[11px] text-muted-soft">
                  {meta}
                </span>
              )}
            </div>
            <FormattedValue
              value={activeValue}
              language={lang}
              className="border-t border-hairline-soft"
            />
          </div>
        );
      }
    }
  }

  return (
    <FormattedValue
      value={value}
      className={cn(topBorder && 'border-t border-hairline-soft')}
    />
  );
}

function ReturnRow({
  value,
  steps,
}: {
  value: unknown;
  steps: ScriptStep[];
}): ReactElement {
  const [open, setOpen] = useState(false);

  return (
    <div className="border-t border-hairline">
      <button
        type="button"
        aria-expanded={open}
        className={cn(
          'flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-muted-soft transition-colors hover:bg-floor-hover',
          open && 'bg-floor-hover/60',
        )}
        onClick={() => setOpen(!open)}
      >
        <span className="w-3 shrink-0">
          <ChevronRightIcon
            size={12}
            className={cn(
              'transition-transform duration-(--duration-fast)',
              open && 'rotate-90',
            )}
          />
        </span>
        <Tooltip>
          <TooltipTrigger
            render={<span />}
            className="inline-flex min-w-10 shrink-0 items-center gap-1"
          >
            Result
            <InfoIcon size={11} className="text-muted-soft/80" />
          </TooltipTrigger>
          <TooltipContent>
            The data this script returned to the agent.
          </TooltipContent>
        </Tooltip>
        <span className="min-w-0 flex-1 truncate text-ink">
          {returnSummary(value)}
        </span>
        <span className="shrink-0 text-[11.5px] text-muted-soft">
          {open ? 'Hide' : 'View'}
        </span>
      </button>
      {open && <ReadableValue value={value} steps={steps} />}
    </div>
  );
}

type ReadPreviewState =
  | {kind: 'loading'}
  | {kind: 'text'; text: string}
  | {kind: 'image'; url: string}
  | {kind: 'note'; message: string};

function ReadFilePreview({path}: {path: string}): ReactElement {
  const [state, setState] = useState<ReadPreviewState>({kind: 'loading'});

  useEffect(() => {
    let cancelled = false;

    host
      .readFile(path)
      .then(artifact => {
        if (cancelled) return;

        if (artifact.type === 'text') {
          setState({kind: 'text', text: artifact.text});
        } else if (artifact.type === 'image') {
          setState({kind: 'image', url: artifact.url});
        } else if (artifact.type === 'unsupported') {
          setState({kind: 'note', message: artifact.reason});
        } else {
          setState({
            kind: 'note',
            message: 'Preview unavailable in transcript',
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setState({kind: 'note', message: 'File could not be read'});
        }
      });

    return () => {
      cancelled = true;
    };
  }, [path]);

  if (state.kind === 'loading') {
    return (
      <div className="border-t border-hairline-soft bg-code-bg px-3.5 py-2 text-[11.5px] text-muted-soft">
        Loading file…
      </div>
    );
  }

  if (state.kind === 'image') {
    return (
      <div className="border-t border-hairline-soft bg-code-bg p-3">
        <img
          src={state.url}
          alt={path}
          className="max-h-[260px] rounded-(--radius-sm)"
        />
      </div>
    );
  }

  if (state.kind === 'note') {
    return (
      <div className="border-t border-hairline-soft bg-code-bg px-3.5 py-2 text-[11.5px] text-muted-soft">
        {state.message}
      </div>
    );
  }

  return (
    <CodeBlock
      language={languageFor(path)}
      code={state.text}
      startingLineNumber={1}
      className="max-h-[300px] rounded-none border-0 border-t border-hairline-soft"
    />
  );
}

const SEARCH_LINE = /^(.+?):(\d+):(.*)$/;

function SearchOutput({output}: {output: string}): ReactElement {
  const {openFile} = useArtifacts();
  const lines = output.split('\n').filter(Boolean);
  const parsed = lines.map(line => {
    const m = SEARCH_LINE.exec(line);

    return m
      ? {path: m[1] ?? '', line: m[2] ?? '', text: m[3] ?? ''}
      : {raw: line};
  });

  return (
    <div className="max-h-[300px] overflow-auto border-t border-hairline-soft bg-code-bg px-3.5 py-2 font-mono text-[11.5px] leading-relaxed">
      {parsed.map((entry, idx) =>
        'raw' in entry ? (
          <div
            key={idx}
            className="text-muted-soft [overflow-wrap:anywhere] whitespace-pre-wrap"
          >
            {entry.raw}
          </div>
        ) : (
          <div key={idx} className="flex items-baseline gap-2 py-0.5">
            {openFile ? (
              <button
                type="button"
                onClick={() => openFile(entry.path)}
                className="shrink-0 cursor-pointer text-muted-ink hover:text-ink hover:underline"
              >
                {entry.path}
                <span className="text-muted-soft">:{entry.line}</span>
              </button>
            ) : (
              <span className="shrink-0 text-muted-ink">
                {entry.path}
                <span className="text-muted-soft">:{entry.line}</span>
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-ink">
              {entry.text.trim()}
            </span>
          </div>
        ),
      )}
    </div>
  );
}

function StepOutput({step}: {step: ScriptStep}): ReactElement | null {
  if (!step.output) return null;

  if (step.tool === 'list_files') {
    return (
      <FileTree
        output={step.output}
        className="max-h-[300px] rounded-none border-0 border-t border-hairline-soft bg-code-bg px-2 py-1.5"
      />
    );
  }

  if (step.tool === 'search') {
    return <SearchOutput output={step.output} />;
  }

  return (
    <FormattedValue
      value={step.output}
      className="max-h-[300px] border-t border-hairline-soft"
    />
  );
}

function OpenFileButton({
  path,
  visible,
}: {
  path: string;
  visible: boolean;
}): ReactElement | null {
  const {openFile, canSplit} = useArtifacts();
  if (!openFile || !path) return null;

  return (
    <WithSplitMenu
      onOpen={() => openFile(path)}
      onSplit={canSplit ? edge => openFile(path, edge) : undefined}
    >
      <button
        type="button"
        onClick={() => openFile(path)}
        className={cn(
          'shrink-0 cursor-pointer rounded-(--radius-sm) px-1.5 py-px text-[11px] text-muted-soft transition-opacity hover:bg-surface-strong hover:text-ink',
          visible ? 'opacity-100' : 'opacity-0 group-hover/step:opacity-100',
        )}
      >
        Open
      </button>
    </WithSplitMenu>
  );
}

function isNonZeroExit(step: ScriptStep): boolean {
  return step.status === 'error' && step.exitCode !== undefined;
}

function InlineStep({
  step,
  label,
  edits,
  single,
  scriptOk,
}: {
  step: ScriptStep;
  label: string;
  edits: ToolFileEdit[];
  single: boolean;
  scriptOk?: boolean;
}) {
  const softExit = Boolean(scriptOk) && isNonZeroExit(step);
  const canReadPreview =
    step.tool === 'read_file' &&
    step.status === 'ok' &&
    Boolean(step.subject) &&
    !step.output;

  const changes = edits.filter(e => e.kind === 'edit');
  const expandable = !!step.output || changes.length > 0 || canReadPreview;
  const autoOpen = single && !canReadPreview;
  const [open, setOpen] = useState(
    autoOpen || (step.status === 'error' && !softExit),
  );

  const interactive = expandable && !autoOpen;
  const isFileStep = FILE_TOOLS.has(step.tool) && Boolean(step.subject);

  const subjectContent = (
    <>
      <span className="w-3 shrink-0">
        {interactive && (
          <ChevronRightIcon
            size={12}
            className={cn(
              'transition-transform duration-(--duration-fast)',
              open && 'rotate-90',
            )}
          />
        )}
      </span>
      <span className="min-w-10 shrink-0 text-muted-soft">{label}</span>
      <span
        className={cn(
          'min-w-0 flex-1 text-ink',
          open ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'truncate',
          step.tool === 'run_command' && 'font-mono',
        )}
      >
        {step.subject}
      </span>
    </>
  );

  return (
    <div>
      <div
        className={cn(
          'group/step flex w-full items-center gap-2 px-3 py-1.5 text-muted-soft transition-colors',
          interactive && 'hover:bg-floor-hover',
          open && interactive && 'bg-floor-hover/60',
        )}
      >
        {interactive ? (
          <button
            type="button"
            aria-expanded={open}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
            onClick={() => setOpen(!open)}
          >
            {subjectContent}
          </button>
        ) : (
          <div
            className="flex min-w-0 flex-1 items-center gap-2"
            title={step.subject}
          >
            {subjectContent}
          </div>
        )}
        {isFileStep && <OpenFileButton path={step.subject} visible={open} />}
        <span
          className={cn(
            'shrink-0 font-mono text-[11.5px] tabular-nums',
            stepStatusTone(step, softExit),
          )}
        >
          {stepStatus(step)}
        </span>
      </div>
      {open && (step.output || canReadPreview || changes.length > 0) && (
        <div className="border-b border-hairline-soft">
          {step.output && <StepOutput step={step} />}
          {canReadPreview && (
            <ReadFilePreview key={step.subject} path={step.subject} />
          )}
          {changes.length > 0 && (
            <div className="border-t border-hairline-soft bg-code-bg p-2">
              <ChangeCard path={step.subject} edits={changes} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ScriptStepsList({
  steps,
  fileEdits,
  label,
  scriptOk,
}: {
  steps: ScriptStep[];
  fileEdits?: ToolFileEdit[];
  label: (tool: string) => string;
  scriptOk: boolean;
}): ReactElement {
  return (
    <div className="py-1">
      {steps.map((step, i) => {
        // Without an operation id, a repeated edit to the same file cannot be attributed reliably.
        const editable =
          step.status === 'ok' &&
          (step.tool === 'edit_file' || step.tool === 'multi_edit');

        const unique =
          editable &&
          steps.filter(
            s =>
              s.subject === step.subject &&
              (s.tool === 'edit_file' || s.tool === 'multi_edit'),
          ).length === 1;

        return (
          <InlineStep
            key={i}
            step={step}
            label={step.tool === 'call_tool' ? 'Call' : label(step.tool)}
            edits={
              unique
                ? (fileEdits?.filter(e => e.path === step.subject) ?? [])
                : []
            }
            single={steps.length === 1}
            scriptOk={scriptOk}
          />
        );
      })}
    </div>
  );
}

function shellResult(result: unknown) {
  return result &&
    typeof result === 'object' &&
    'output' in result &&
    typeof result.output === 'string' &&
    'exitCode' in result
    ? result
    : null;
}

function decodeResult(output: string, shown: number) {
  const data = parseOutput(output);
  const payload =
    data && typeof data === 'object' && !Array.isArray(data) ? data : null;

  let result: unknown = data;
  if (payload && 'meta' in payload) result = undefined;
  if (payload && 'result' in payload) result = payload.result;
  const logs =
    payload && 'logs' in payload && Array.isArray(payload.logs)
      ? payload.logs.join('\n')
      : '';

  const timeout =
    payload !== null && 'timedOut' in payload && payload.timedOut === true;

  const shell = shellResult(result);
  const value = shell ? String(shell.output) : result;
  const text = shell ? String(shell.output) : print(result);

  const meta = payload && 'meta' in payload ? payload.meta : null;
  const calls =
    meta &&
    typeof meta === 'object' &&
    'calls' in meta &&
    typeof meta.calls === 'number'
      ? meta.calls
      : 0;

  return {
    data,
    logs,
    timeout,
    value,
    text,
    exitCode: shell?.exitCode,
    omitted: shown ? calls - shown : 0,
  };
}

function scriptStatus(item: ScriptItem, timeout: boolean, steps: ScriptStep[]) {
  if (timeout) return 'Timed out';
  if (item.stopped) return 'Stopped';
  if (item.status === 'error') return 'Script failed';
  if (item.status === 'running') return 'Running';
  if (
    item.input &&
    typeof item.input === 'object' &&
    'background' in item.input &&
    item.input.background
  )
    return 'Started in background';
  const softExits = steps.filter(isNonZeroExit).length;
  const failures = steps.filter(
    s => s.status === 'error' && !isNonZeroExit(s),
  ).length;

  const files = new Set(item.fileEdits?.map(e => e.path)).size;
  const summary = [
    files && count(files, 'file') + ' changed',
    steps.some(s => s.status === 'running') && 'Unfinished operations',
    failures && count(failures, 'step') + ' failed',
    softExits && count(softExits, 'non-zero exit'),
  ]
    .filter(Boolean)
    .join(' · ');

  return summary || 'Completed';
}

export function ScriptSummary({item}: {item: ScriptItem}): ReactElement | null {
  const steps = item.scriptSteps;
  if (!steps?.length) return null;
  const failed = steps.filter(s => s.status === 'error' && !isNonZeroExit(s));
  const timedOut = item.summary?.includes('(timed out after ');
  const timing = item.summary?.match(/\((\d+) calls?, (\d+ms)\)$/);
  let text = timing
    ? count(Number(timing[1]), 'call') + ' · ' + timing[2]
    : count(steps.length, 'call');

  if (failed.length)
    text =
      steps.length === 1 && steps[0]
        ? stepStatus(steps[0])
        : count(failed.length, 'step') + ' failed';
  if (timedOut) text = 'Timed out';

  return (
    <span
      className={cn(
        'shrink-0 text-[12px]',
        failed.length || timedOut ? 'text-danger' : 'text-muted-soft',
      )}
    >
      {text}
    </span>
  );
}

export function ScriptResult({
  item,
  label,
}: {
  item: ScriptItem;
  label: (tool: string) => string;
}): ReactElement {
  const [view, setView] = useState<'steps' | 'script' | 'raw'>('steps');
  const code =
    item.input &&
    typeof item.input === 'object' &&
    'code' in item.input &&
    typeof item.input.code === 'string'
      ? item.input.code
      : '';

  const steps = item.scriptSteps ?? [];
  const {data, logs, timeout, value, text, exitCode, omitted} = decodeResult(
    item.output,
    steps.length,
  );

  const status = scriptStatus(item, timeout, steps);
  const failed =
    timeout ||
    item.status === 'error' ||
    steps.some(s => s.status === 'error' && !isNonZeroExit(s));

  const repeated = steps.some(s => s.output === text);
  const hasReturn =
    value !== undefined && value !== null && value !== '' && !repeated;

  const rawLabel = typeof data === 'string' ? 'Raw' : 'Raw JSON';
  const rawView = formatRawView(data);
  const hasStepsView =
    steps.length > 0 || omitted > 0 || Boolean(logs) || hasReturn;

  const views: Array<{id: 'steps' | 'script' | 'raw'; label: string}> = [];

  if (hasStepsView) {
    views.push({id: 'steps', label: steps.length > 0 ? 'Steps' : 'Result'});
  }

  if (code) views.push({id: 'script', label: 'Script'});
  if (item.output) views.push({id: 'raw', label: rawLabel});
  const activeView = views.some(v => v.id === view)
    ? view
    : (views[0]?.id ?? 'steps');

  return (
    <div className="mt-1.5 mb-2 ml-1.5 overflow-hidden rounded-(--radius-card) border border-hairline bg-surface text-[12px] text-ink">
      <div className="flex items-center gap-1 border-b border-hairline px-3 py-1.5">
        <span className={cn('flex-1', failed && 'text-danger')}>
          {status}
          {exitCode != null && !steps.length
            ? ' · Exit ' + String(exitCode)
            : ''}
        </span>
        {views.length > 1 &&
          views.map(v => {
            const active = activeView === v.id;

            return (
              <button
                key={v.id}
                type="button"
                aria-pressed={active}
                className={cn(
                  'cursor-pointer rounded-(--radius-sm) px-1.5 py-0.5 text-[11.5px] transition-colors',
                  active
                    ? 'bg-selected font-medium text-on-selected'
                    : 'text-muted-soft hover:bg-floor-hover hover:text-ink',
                )}
                onClick={() => setView(v.id)}
              >
                {v.label}
              </button>
            );
          })}
      </div>
      {activeView === 'script' && (
        <CodeBlock
          language="javascript"
          code={code}
          wrap
          className="rounded-none border-0"
        />
      )}
      {activeView === 'raw' &&
        (rawView.isJson ? (
          <CodeBlock
            language="json"
            code={rawView.text}
            wrap
            className="rounded-none border-0"
          />
        ) : (
          <CodePre className="rounded-none border-0">{rawView.text}</CodePre>
        ))}
      {activeView === 'steps' && (
        <div>
          {steps.length > 0 && (
            <ScriptStepsList
              steps={steps}
              fileEdits={item.fileEdits}
              label={label}
              scriptOk={!timeout && item.status === 'ok'}
            />
          )}
          {omitted > 0 && (
            <p className="border-t border-hairline-soft px-3 py-1.5 text-muted-soft">
              {count(omitted, 'additional call')} not shown
            </p>
          )}
          {logs && (
            <CodePre className="rounded-none border-0 border-t border-hairline-soft">
              {logs}
            </CodePre>
          )}
          {hasReturn &&
            (steps.length > 0 ? (
              <ReturnRow value={value} steps={steps} />
            ) : (
              <ReadableValue value={value} steps={steps} topBorder={false} />
            ))}
        </div>
      )}
    </div>
  );
}
