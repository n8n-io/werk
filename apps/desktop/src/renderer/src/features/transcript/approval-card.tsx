import {
  describeRule,
  type PendingAction,
  type PermissionRule,
} from '@n8n-werk/protocol';
import {ClockIcon} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {CodePre} from '@/components/code-block';
import {
  CheckIcon,
  ChevronRightIcon,
  ShieldIcon,
  TerminalIcon,
  XIcon,
} from '@/components/icons';
import {Button} from '@/components/ui/button';
import {type ArtifactFix, useArtifacts} from '@/features/artifacts/context';
import {FollowReplyCard, McpLogo} from '@/features/mcp';
import {CARD_ARM_MS, focusAfterAnswer} from '@/features/vim/cards';
import {CARD_TARGET, cardAnswerTarget} from '@/features/vim/nav-targets';
import {VimKeyHint} from '@/features/vim/vim-key-hint';
import {focusArrived} from '@/lib/focus';
import {cn} from '@/lib/utils';
import {useVimMode} from '@/lib/vim-mode';

import {
  type ApprovalChoice,
  approvalReply,
  initialPicks,
} from './approval-answers';
import type {Answer, Item} from './transcript-reducer';

/**
 * Draft rejection notes keyed by approval item id so typing in a single card is preserved if a
 * second concurrent approval arrives and transitions the view to ApprovalBatchCard.
 */
const draftNotes = new Map<string, string>();

function readDraftNote(ids: readonly string[]): string {
  for (const id of ids) {
    const saved = draftNotes.get(id);
    if (saved) return saved;
  }

  return '';
}

function clearDraftNotes(ids: readonly string[]): void {
  for (const id of ids) draftNotes.delete(id);
}

function reasonLine(action: PendingAction): string | null {
  if (action.kind === 'exec') {
    if (action.outsideSandbox)
      return `The sandbox blocked it${action.reason ? `: ${action.reason}.` : '.'} Outside it, it can change any of your files.`;

    return action.reason ?? null;
  }

  if (action.kind === 'mcp') return action.reason ?? null;

  if (action.kind === 'external')
    return `It wants ${action.path}, which opens this folder to the thread.`;

  return null;
}

export function ApprovalCard({
  item,
  onAnswer,
}: {
  item: Extract<Item, {kind: 'approval'}>;
  onAnswer: Answer;
}) {
  const [note, setNoteState] = useState(() => readDraftNote([item.id]));

  const setNote = (value: string) => {
    setNoteState(value);
    if (value) draftNotes.set(item.id, value);
    else draftNotes.delete(item.id);
  };

  // Suggested rules, and which ones Always allow saves: all, unless the user unticks some of several.
  const rules: PermissionRule[] = item.suggest ?? [];
  const [picked, setPicked] = useState<boolean[]>(() => initialPicks(rules));
  // With several rules, Always allow first lists them to choose from, and saves on the second press.
  const [choosing, setChoosing] = useState(false);
  const alwaysRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const vim = useVimMode();
  const only = rules.length === 1 ? rules[0] : undefined;
  const {fix} = useArtifacts();
  const {action} = item;
  const where = item.scope ? ` in ${item.scope.name}` : '';
  const pending = item.status === 'pending';
  // App proposals and questions have their own cards; see ProposalCard and QuestionCard.
  if (action.kind === 'app' || action.kind === 'question') return null;
  if (action.kind === 'mcp' && action.followReply)
    return (
      <FollowReplyCard
        action={action}
        status={item.status}
        expired={item.expired}
        onAnswer={approved => onAnswer(item.id, approved)}
      />
    );

  const answer = (choice: ApprovalChoice) => {
    const reply = approvalReply(choice, {rules, picked, note});
    const card = cardRef.current;

    clearDraftNotes([item.id]);
    // Answered from the keyboard in Vim mode, it goes on to the next card waiting, or the composer, not the page.
    if (vim && card?.contains(document.activeElement)) focusAfterAnswer(card);
    onAnswer(item.id, reply.approved, reply.note, undefined, reply.remember);
  };

  const always = () => {
    if (rules.length < 2 || choosing) {
      answer('always');

      return;
    }

    setChoosing(true);
    // The same button now saves what's ticked; it keeps the keyboard so a second press does.
    alwaysRef.current?.focus();
  };

  // Laid out like the subagents card: a header line, what it would do in an inset panel, then the decision.
  const code =
    'rounded-none border-0 bg-transparent px-3 py-2.5 text-[12px] leading-[1.6]';

  // Why it's asked, in a quiet line under the title.
  const why = reasonLine(action);

  return (
    <div
      ref={cardRef}
      {...(pending && CARD_TARGET)}
      onKeyDown={
        pending && choosing
          ? e => {
              if (e.key !== 'Escape') return;
              e.preventDefault();
              e.stopPropagation();
              setChoosing(false);
              alwaysRef.current?.focus();
            }
          : undefined
      }
      className={cn(
        'overflow-hidden rounded-[16px] border border-hairline bg-surface-card',
        item.status === 'rejected' && !item.expired && 'opacity-65',
      )}
    >
      <div className="flex items-start gap-2 px-4 pt-2.5 pb-2 type-small text-ink">
        <span className="flex h-5 shrink-0 items-center text-muted-ink">
          {action.kind === 'exec' ? (
            <TerminalIcon size={14} />
          ) : action.kind === 'mcp' ? (
            <McpLogo server={action.server} size={14} />
          ) : (
            <ShieldIcon size={14} />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cn(
              'min-w-0 leading-5 font-medium',
              action.kind === 'write'
                ? 'flex items-baseline gap-1 whitespace-pre'
                : (action.kind === 'mcp' || action.kind === 'exec') &&
                    action.summary
                  ? 'text-pretty'
                  : 'truncate',
            )}
          >
            {action.kind === 'write' ? (
              <>
                <span className="shrink-0">{pending ? 'Write' : 'Wrote'}</span>
                <PathText path={action.path} />
              </>
            ) : action.kind === 'mcp' && action.summary ? (
              action.summary
            ) : action.kind === 'exec' && action.summary ? (
              action.summary
            ) : action.kind === 'exec' ? (
              action.outsideSandbox ? (
                pending ? (
                  'Run this command outside the sandbox?'
                ) : (
                  'Command outside the sandbox'
                )
              ) : pending ? (
                'Run this command?'
              ) : (
                'Command'
              )
            ) : action.kind === 'mcp' ? (
              `${pending ? 'Use' : 'Used'} ${action.tool} from ${action.server}${pending ? '?' : ''}`
            ) : action.kind === 'external' ? (
              pending ? (
                'Allow access outside the workspace?'
              ) : (
                'Access outside the workspace'
              )
            ) : null}
          </span>
          {why && (
            <span className="type-caption text-pretty text-muted-ink">
              {why}
            </span>
          )}
        </span>
        {!pending && (
          <Outcome
            outcome={
              item.expired
                ? 'expired'
                : item.status === 'approved'
                  ? 'approved'
                  : 'rejected'
            }
          />
        )}
      </div>
      <div
        className={cn(
          'mx-2 overflow-hidden rounded-[12px] border border-hairline-soft bg-surface',
          !pending && !(item.expired && fix) && 'mb-2',
        )}
      >
        {action.kind === 'exec' && action.summary ? (
          <details className="group type-caption text-muted-ink">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-1 px-3 py-2 select-none hover:text-ink [&::-webkit-details-marker]:hidden">
              <ChevronRightIcon
                size={12}
                className="transition-transform group-open:rotate-90"
              />
              {action.outsideSandbox
                ? 'View command (outside sandbox)'
                : 'View command'}
            </summary>
            <CodePre
              className={cn(code, 'max-h-60 border-t border-hairline-soft')}
            >
              {action.command}
            </CodePre>
          </details>
        ) : action.kind === 'exec' ? (
          <CodePre className={code}>{action.command}</CodePre>
        ) : action.kind === 'mcp' && action.summary ? (
          // The sentence says what it would do; the request itself stays a click away for whoever wants to check it.
          <details className="group type-caption text-muted-ink">
            <summary className="flex w-fit cursor-pointer list-none items-center gap-1 px-3 py-2 select-none hover:text-ink [&::-webkit-details-marker]:hidden">
              <ChevronRightIcon
                size={12}
                className="transition-transform group-open:rotate-90"
              />
              {action.tool} from {action.server}
            </summary>
            <CodePre
              className={cn(code, 'max-h-60 border-t border-hairline-soft')}
            >
              {JSON.stringify(action.input, null, 2)}
            </CodePre>
          </details>
        ) : action.kind === 'mcp' ? (
          <CodePre className={cn(code, 'max-h-60')}>
            {JSON.stringify(action.input, null, 2)}
          </CodePre>
        ) : action.kind === 'external' ? (
          <CodePre className={code}>{action.directory}</CodePre>
        ) : (
          <CodePre className={cn(code, 'max-h-80')}>
            {action.preview.split('\n').map((line, i) => (
              <div
                // Diff lines repeat and never reorder
                key={i}
                className={cn(
                  line.startsWith('+ ') && 'bg-success-soft text-success-ink',
                  line.startsWith('- ') && 'bg-error-soft text-error-ink',
                )}
              >
                {line}
              </div>
            ))}
          </CodePre>
        )}
      </div>
      {item.expired && fix && <RunItNow item={item} fix={fix} />}
      {pending && choosing && (
        <fieldset className="flex flex-col gap-1 px-4 pt-2.5">
          <legend className="pb-1 type-caption text-muted-ink">
            Always allow:
          </legend>
          {rules.map((rule, i) => (
            <label
              // Suggestions are fixed for the card's lifetime
              key={i}
              title={describeRule(rule)}
              className="flex w-fit max-w-full min-w-0 items-center gap-2 type-caption text-muted-ink"
            >
              <input
                type="checkbox"
                className="size-3.5 shrink-0"
                checked={picked[i]}
                onChange={e =>
                  setPicked(p =>
                    p.map((v, j) => (j === i ? e.target.checked : v)),
                  )
                }
              />
              <span className="truncate">{describeRule(rule)}</span>
            </label>
          ))}
        </fieldset>
      )}
      {pending && (
        <div className="flex flex-wrap items-center justify-end gap-1.5 py-2 pr-2.5 pl-4">
          {/* A quiet line rather than a field: most answers are a click, a note is the exception. */}
          <input
            dir="auto"
            className="h-7 min-w-32 flex-1 bg-transparent type-small text-ink outline-none placeholder:text-muted-soft"
            placeholder="Or tell the agent what to do instead…"
            aria-label="Note for the agent"
            value={note}
            onChange={e => setNote(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && answer('reject')}
          />
          <Button
            variant="ghost"
            size="sm"
            {...cardAnswerTarget('reject')}
            onClick={() => answer('reject')}
          >
            Reject
            <VimKeyHint command="card.reject" />
          </Button>
          {rules.length > 0 && (
            <Button
              ref={alwaysRef}
              variant="outline"
              size="sm"
              disabled={choosing && !picked.some(Boolean)}
              // One rule needs no telling apart: the card already shows what it covers.
              title={
                only
                  ? `Don't ask again${where}: ${describeRule(only)}`
                  : choosing
                    ? 'Save the ticked rules and allow this'
                    : 'Choose what to stop asking about'
              }
              {...cardAnswerTarget('always')}
              onClick={always}
            >
              {choosing ? 'Always allow these' : 'Always allow'}
              {where}
              <VimKeyHint command="card.always" />
            </Button>
          )}
          <Button
            size="sm"
            {...cardAnswerTarget('allow')}
            onClick={() => answer('allow')}
            ref={focusArrived}
          >
            Allow
            <VimKeyHint command="card.allow" />
          </Button>
        </div>
      )}
    </div>
  );
}

/** A single rule shared by every item in a pending batch, when all items offer the same one-rule suggestion. */
function commonBatchRule(
  items: readonly Extract<Item, {kind: 'approval'}>[],
): PermissionRule | undefined {
  const first = items[0]?.suggest;
  if (!first || first.length !== 1) return undefined;
  const candidate = first[0]!;
  const key = JSON.stringify(candidate);
  const scope = items[0]!.scope?.id;

  return items.every(
    item =>
      item.suggest?.length === 1 &&
      JSON.stringify(item.suggest[0]) === key &&
      item.scope?.id === scope,
  )
    ? candidate
    : undefined;
}

/** Short one-line label for an item inside a grouped approval card. */
function batchRowLabel(action: PendingAction): string {
  switch (action.kind) {
    case 'mcp':
      return `${action.tool} (${action.server})`;
    case 'exec':
      return action.summary ?? action.command;
    case 'write':
      return `Write ${action.path}`;
    case 'external':
      return `Access ${action.directory}`;
    default:
      return 'Action';
  }
}

/** Compact one-line summary of an MCP tool's arguments so similar rows are scannable before expanding. */
function compactMcpArgs(input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const parts: string[] = [];

  for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
    if (val === undefined || val === null || val === '') continue;
    let formatted: string;

    if (typeof val === 'string') {
      const clean = val.replace(/\s+/g, ' ').trim();
      formatted = clean.length > 44 ? `${clean.slice(0, 43)}…` : clean;
    } else if (typeof val === 'number' || typeof val === 'boolean') {
      formatted = String(val);
    } else {
      const json = JSON.stringify(val);
      formatted = json.length > 36 ? `${json.slice(0, 35)}…` : json;
    }

    parts.push(`${key}: ${formatted}`);
    if (parts.length >= 4) break;
  }

  return parts.length > 0 ? parts.join(' · ') : null;
}

/** The batch card's title. `waiting` counts only the approvals still to be answered, not the ones already settled. */
function approvalBatchTitle(
  waiting: number,
  {
    server,
    tool,
    commands,
  }: {server?: string | null; tool?: string | null; commands: boolean},
): string {
  const count = (noun: string) =>
    `${waiting} ${noun}${waiting === 1 ? '' : 's'}`;

  if (server && tool) return `${count(`${tool} call`)} from ${server}`;
  if (server) return `${count('action')} from ${server}`;

  return `${count(commands ? 'command' : 'approval')} waiting`;
}

/** Grouped card for 2+ concurrent pending approvals, with per-item inspection and batch actions. */
export function ApprovalBatchCard({
  items,
  onAnswer,
}: {
  items: Extract<Item, {kind: 'approval'}>[];
  onAnswer: Answer;
}) {
  const [note, setNoteState] = useState(() =>
    readDraftNote(items.map(i => i.id)),
  );

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  // Disarm batch buttons briefly whenever new pending requests join an already-visible batch so a
  // focused Enter/Space press cannot accidentally approve an action the user has not seen yet.
  const [batchArmed, setBatchArmed] = useState(true);
  const armTimerRef = useRef<number | null>(null);
  const seenPendingIdsRef = useRef<Set<string>>(
    new Set(items.filter(i => i.status === 'pending').map(i => i.id)),
  );

  const cardRef = useRef<HTMLDivElement>(null);
  const vim = useVimMode();

  const allMcp = items.every(i => i.action.kind === 'mcp');
  const firstServer =
    allMcp && items[0]?.action.kind === 'mcp' ? items[0].action.server : null;

  const sameServer =
    firstServer !== null &&
    items.every(
      i => i.action.kind === 'mcp' && i.action.server === firstServer,
    );

  const firstTool =
    sameServer && items[0]?.action.kind === 'mcp' ? items[0].action.tool : null;

  const sameTool =
    firstTool !== null &&
    items.every(i => i.action.kind === 'mcp' && i.action.tool === firstTool);

  const allExec = items.every(i => i.action.kind === 'exec');

  const pendingItems = items.filter(i => i.status === 'pending');
  const pendingKey = pendingItems.map(i => i.id).join(',');

  useEffect(() => {
    const seen = seenPendingIdsRef.current;
    let added = false;

    for (const item of pendingItems) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        added = true;
      }
    }

    if (!added) return;
    setBatchArmed(false);
    if (armTimerRef.current !== null) window.clearTimeout(armTimerRef.current);
    armTimerRef.current = window.setTimeout(() => {
      armTimerRef.current = null;
      setBatchArmed(true);
    }, CARD_ARM_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- pendingKey captures pending id membership changes
  }, [pendingKey]);

  useEffect(
    () => () => {
      if (armTimerRef.current !== null) {
        window.clearTimeout(armTimerRef.current);
        armTimerRef.current = null;
      }
    },
    [],
  );

  const setNote = (value: string) => {
    setNoteState(value);
    const anchor = items[0]?.id;
    if (!anchor) return;
    if (value) draftNotes.set(anchor, value);
    else clearDraftNotes(items.map(i => i.id));
  };

  const toggleRow = (id: string) => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);

      return next;
    });
  };

  const resolvedCount = items.length - pendingItems.length;
  const reasons = items.map(i => reasonLine(i.action));
  const sharedWhy =
    reasons[0] && reasons.every(r => r === reasons[0]) ? reasons[0] : null;

  const commonRule = commonBatchRule(pendingItems);
  const scope = commonRule && pendingItems[0]?.scope;
  const where = scope ? ` in ${scope.name}` : '';

  const title = approvalBatchTitle(pendingItems.length, {
    server: sameServer ? firstServer : null,
    tool: sameTool ? firstTool : null,
    commands: allExec,
  });

  const moveFocusIfVim = () => {
    const card = cardRef.current;
    if (vim && card?.contains(document.activeElement)) focusAfterAnswer(card);
  };

  const answerRow = (id: string, approved: boolean) => {
    const card = cardRef.current;
    const hadFocus = Boolean(card?.contains(document.activeElement));
    const remaining = pendingItems.filter(i => i.id !== id);
    const text = !approved ? note.trim() || undefined : undefined;

    if (remaining.length === 0) {
      clearDraftNotes(items.map(i => i.id));
      if (hadFocus && card) focusAfterAnswer(card);
    } else if (hadFocus && card) {
      // Move keyboard focus to the next pending row's expand toggle (not Allow) so holding Enter
      // on Reject cannot accidentally approve remaining requests via key repeat.
      const nextId = remaining[0]!.id;
      const nextToggle = card.querySelector<HTMLButtonElement>(
        `button[data-row-toggle="${CSS.escape(nextId)}"]`,
      );

      nextToggle?.focus();
    }

    if (text) setNote('');
    onAnswer(id, approved, text);
  };

  const allowAll = () => {
    if (!batchArmed) return;
    clearDraftNotes(items.map(i => i.id));
    moveFocusIfVim();
    for (const item of pendingItems) onAnswer(item.id, true);
  };

  const alwaysAllowAll = () => {
    if (!batchArmed) return;
    const firstPending = pendingItems[0];
    if (!commonRule || !firstPending) return;
    clearDraftNotes(items.map(i => i.id));
    moveFocusIfVim();
    // Saving the shared rule on the first pending item cascades to all matching waiting siblings in ApprovalFlow.
    onAnswer(firstPending.id, true, undefined, undefined, [commonRule]);
  };

  const rejectAll = () => {
    if (!batchArmed) return;
    clearDraftNotes(items.map(i => i.id));
    moveFocusIfVim();
    const text = note.trim() || undefined;
    for (const item of pendingItems) onAnswer(item.id, false, text);
  };

  const rejectLabel =
    resolvedCount === 0
      ? 'Reject all'
      : pendingItems.length === 1
        ? 'Reject'
        : 'Reject remaining';

  const allowLabel =
    resolvedCount === 0
      ? 'Allow all'
      : pendingItems.length === 1
        ? 'Allow'
        : 'Allow remaining';

  const code =
    'rounded-none border-0 bg-transparent px-3 py-2.5 text-[12px] leading-[1.6]';

  return (
    <div
      ref={cardRef}
      {...CARD_TARGET}
      className="overflow-hidden rounded-[16px] border border-hairline bg-surface-card"
    >
      <div className="flex items-start gap-2 px-4 pt-2.5 pb-2 type-small text-ink">
        <span className="flex h-5 shrink-0 items-center text-muted-ink">
          {sameServer && firstServer ? (
            <McpLogo server={firstServer} size={14} />
          ) : allExec ? (
            <TerminalIcon size={14} />
          ) : (
            <ShieldIcon size={14} />
          )}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="min-w-0 truncate leading-5 font-medium">
            {title}
          </span>
          {sharedWhy && (
            <span className="type-caption text-pretty text-muted-ink">
              {sharedWhy}
            </span>
          )}
        </span>
        {resolvedCount > 0 && (
          <span className="flex h-5 shrink-0 items-center type-caption text-muted-ink">
            {resolvedCount} answered
          </span>
        )}
      </div>
      <div className="mx-2 divide-y divide-hairline-soft overflow-hidden rounded-[12px] border border-hairline-soft bg-surface">
        {items.map((item, idx) => {
          const {action} = item;
          const rowPending = item.status === 'pending';
          const rowWhy = sharedWhy ? null : reasonLine(action);
          const open = expanded.has(item.id);
          const mcpPreview =
            action.kind === 'mcp' ? compactMcpArgs(action.input) : null;

          // Always keep the actual MCP tool (and server in mixed-server batches) visible so
          // untrusted or bot-authored summaries can never hide what will actually run.
          const primaryLabel =
            sameTool && action.kind === 'mcp'
              ? (action.summary ?? `#${idx + 1}`)
              : sameServer && action.kind === 'mcp'
                ? action.tool
                : batchRowLabel(action);

          const secondaryDetail =
            action.kind === 'mcp'
              ? !sameTool && action.summary
                ? mcpPreview
                  ? `${action.summary} · ${mcpPreview}`
                  : action.summary
                : mcpPreview
              : null;

          const showSandboxWarning =
            !sharedWhy &&
            action.kind === 'exec' &&
            Boolean(action.outsideSandbox);

          const actionAriaSuffix =
            sameTool && firstTool
              ? `#${idx + 1} (${firstTool})`
              : `#${idx + 1} (${primaryLabel})`;

          return (
            <div
              key={item.id}
              className={cn('min-w-0', !rowPending && 'opacity-65')}
            >
              <div className="flex items-center gap-1.5 pr-2">
                <button
                  type="button"
                  data-row-toggle={item.id}
                  aria-expanded={open}
                  onClick={() => toggleRow(item.id)}
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-3 py-2 text-left type-caption text-muted-ink select-none hover:text-ink"
                >
                  <ChevronRightIcon
                    size={12}
                    className={cn(
                      'shrink-0 transition-transform',
                      open && 'rotate-90',
                    )}
                  />
                  <span
                    className={cn(
                      'shrink-0 text-ink',
                      action.kind === 'exec' && !action.summary && 'font-mono',
                      !secondaryDetail && 'min-w-0 shrink truncate',
                    )}
                  >
                    {primaryLabel}
                  </span>
                  {secondaryDetail && (
                    <span className="min-w-0 flex-1 truncate text-muted-ink">
                      {secondaryDetail}
                    </span>
                  )}
                </button>
                {rowPending ? (
                  <div className="flex shrink-0 items-center gap-0.5 py-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 w-6 px-0 text-muted-ink hover:text-ink"
                      title="Reject this action"
                      aria-label={`Reject ${actionAriaSuffix}`}
                      onClick={() => answerRow(item.id, false)}
                    >
                      <XIcon size={12} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 w-6 px-0 text-muted-ink hover:text-ink"
                      title="Allow this action"
                      aria-label={`Allow ${actionAriaSuffix}`}
                      onClick={() => answerRow(item.id, true)}
                    >
                      <CheckIcon size={12} />
                    </Button>
                  </div>
                ) : (
                  <div className="shrink-0 pr-1">
                    <Outcome
                      outcome={
                        item.status === 'approved' ? 'approved' : 'rejected'
                      }
                    />
                  </div>
                )}
              </div>
              {showSandboxWarning && rowWhy && (
                <div className="px-7 pb-2 type-caption text-warning">
                  {rowWhy}
                </div>
              )}
              {open && (
                <>
                  {rowWhy && !showSandboxWarning && (
                    <div className="border-t border-hairline-soft px-3 py-1.5 type-caption text-muted-ink">
                      {rowWhy}
                    </div>
                  )}
                  <div className="border-t border-hairline-soft">
                    {action.kind === 'mcp' ? (
                      <CodePre className={cn(code, 'max-h-52')}>
                        {JSON.stringify(action.input, null, 2)}
                      </CodePre>
                    ) : action.kind === 'exec' ? (
                      <CodePre className={cn(code, 'max-h-52')}>
                        {action.command}
                      </CodePre>
                    ) : action.kind === 'external' ? (
                      <CodePre className={code}>{action.directory}</CodePre>
                    ) : action.kind === 'write' ? (
                      <CodePre className={cn(code, 'max-h-60')}>
                        {action.preview}
                      </CodePre>
                    ) : null}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-1.5 py-2 pr-2.5 pl-4">
        <input
          dir="auto"
          className="h-7 min-w-32 flex-1 bg-transparent type-small text-ink outline-none placeholder:text-muted-soft"
          placeholder="Or tell the agent what to do instead…"
          aria-label="Note for the agent"
          value={note}
          onChange={e => setNote(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && rejectAll()}
        />
        <Button
          variant="ghost"
          size="sm"
          disabled={!batchArmed}
          {...cardAnswerTarget('reject')}
          onClick={rejectAll}
        >
          {rejectLabel}
          <VimKeyHint command="card.reject" />
        </Button>
        {commonRule && (
          <Button
            variant="outline"
            size="sm"
            disabled={!batchArmed}
            title={`Don't ask again${where}: ${describeRule(commonRule)}`}
            {...cardAnswerTarget('always')}
            onClick={alwaysAllowAll}
          >
            Always allow{where}
            <VimKeyHint command="card.always" />
          </Button>
        )}
        <Button
          size="sm"
          disabled={!batchArmed}
          {...cardAnswerTarget('allow')}
          onClick={allowAll}
          ref={focusArrived}
        >
          {allowLabel}
          <VimKeyHint command="card.allow" />
        </Button>
      </div>
    </div>
  );
}

/** A path as the rest of the app draws paths: its folder quiet and cut short first, its name in full. */
function PathText({path}: {path: string}) {
  const slash = path.lastIndexOf('/');

  return (
    <span className="flex min-w-0" title={path}>
      {slash > -1 && (
        <span className="min-w-0 truncate font-normal text-muted-ink">
          {path.slice(0, slash + 1)}
        </span>
      )}
      <span className="shrink-0">{path.slice(slash + 1)}</span>
    </span>
  );
}

/** How it was answered, drawn like a finished subagent row: a quiet round mark and a muted word, no colour. */
function Outcome({outcome}: {outcome: 'approved' | 'rejected' | 'expired'}) {
  return (
    <span className="flex h-5 shrink-0 items-center gap-1.5 type-caption text-muted-ink">
      <span className="inline-flex size-4 items-center justify-center rounded-full bg-ink/10 text-ink">
        {outcome === 'approved' ? (
          <CheckIcon size={10} />
        ) : outcome === 'expired' ? (
          <ClockIcon size={10} />
        ) : (
          <XIcon size={10} />
        )}
      </span>
      {outcome === 'approved'
        ? 'Approved'
        : outcome === 'expired'
          ? 'Skipped, nobody answered'
          : 'Rejected'}
    </span>
  );
}

/**
 * A card nobody answered in time: the agent skipped it and went on. Asking again sends the user's message to try it
 * now, which brings a new card up while they're here to answer it.
 */
function RunItNow({
  item,
  fix,
}: {
  item: Extract<Item, {kind: 'approval'}>;
  fix: ArtifactFix;
}) {
  const key = `retry:${item.id}`;
  const queued = fix.queued(key);

  return (
    <div className="flex items-center gap-1.5 py-2 pr-2.5 pl-4">
      <span className="min-w-0 flex-1 type-caption text-muted-ink">
        {queued
          ? 'Asked to run it after the current turn.'
          : 'It waited while nobody was here, so it was skipped.'}
      </span>
      {queued ? (
        <Button variant="ghost" size="sm" onClick={() => fix.unqueue(key)}>
          Cancel
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            fix.send(
              `I'm here now: please ${asked(item.action)}, the one that was skipped because nobody answered.`,
              key,
            )
          }
        >
          Run it now
        </Button>
      )}
    </div>
  );
}

/** What the card asked to do, in a few words, for the message that asks again. */
function asked(action: PendingAction): string {
  switch (action.kind) {
    case 'exec':
      return action.summary
        ? `try again to ${lowerFirst(action.summary.replace(/\?$/, ''))}`
        : `run \`${action.command.slice(0, 200)}\` again`;
    case 'mcp':
      return action.summary
        ? `try again to ${lowerFirst(action.summary.replace(/\?$/, ''))}`
        : `try ${action.tool} from ${action.server} again`;
    case 'write':
      return `write ${action.path} again`;
    case 'external':
      return `try reaching ${action.path} again`;
    default:
      return 'try that again';
  }
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
