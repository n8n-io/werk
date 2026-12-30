import type {AppProposal} from '@n8n-werk/protocol';
import {type KeyboardEvent, useEffect, useRef, useState} from 'react';

import {AlertIcon, CheckIcon, SpinnerIcon, XIcon} from '@/components/icons';
import {
  Kbd,
  type ProposalCardProps,
  ProposalNote,
} from '@/components/proposal-card';
import {ProjectTile} from '@/features/workspaces/project-icon';
import {focusArrived} from '@/lib/focus';
import {cn} from '@/lib/utils';

type ProjectProposal = Extract<AppProposal, {domain: 'workspace'}>;

/** The row the keyboard is on, or the pointer is over; the same tint the question card uses. */
const CURSOR = 'bg-[color-mix(in_srgb,var(--color-ink)_5%,transparent)]';

interface Choice {
  label: string;
  description?: string;
  approved: boolean;
  move?: boolean;
}

/**
 * The agent offers to move this thread to another project, or to register a new project (optionally moving this thread
 * into it). Drawn like the worktree card: the ask, a quiet line on which folders or repositories, then the choices.
 */
export function ProjectProposalCard({
  proposal,
  status,
  result,
  attempts,
  onAnswer,
}: ProposalCardProps<ProjectProposal>) {
  const creating = proposal.action === 'create';
  const updating = proposal.action === 'update';
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [name, setName] = useState(proposal.to);
  const card = useRef<HTMLDivElement>(null);
  const pending = status === 'pending';
  useEffect(() => {
    if (pending) focusArrived(card.current);
  }, [pending]);

  if (status === 'rejected')
    return (
      <ProposalNote icon={<XIcon size={12} />}>
        {updating
          ? `Didn't update ${proposal.from}'s settings`
          : creating
            ? `Didn't add ${proposal.to}`
            : `Stayed in ${proposal.from}`}
      </ProposalNote>
    );

  if (status === 'approved') {
    if (result?.status === 'error')
      return (
        <ProposalNote
          icon={<AlertIcon size={12} />}
          suffix={
            attempts && attempts > 1 ? `(${attempts} attempts)` : undefined
          }
        >
          {updating
            ? `Couldn't update ${proposal.from}: ${result.summary}`
            : creating
              ? `Couldn't add ${proposal.to}: ${result.summary}`
              : `Couldn't move: ${result.summary}`}
        </ProposalNote>
      );

    return (
      <ProposalNote
        icon={
          result?.status === 'running' ? (
            <SpinnerIcon size={12} />
          ) : (
            <CheckIcon size={12} />
          )
        }
      >
        {result?.status === 'running'
          ? updating
            ? `Updating ${proposal.from}'s settings…`
            : creating
              ? proposal.move
                ? `Adding ${proposal.to} and moving there…`
                : `Adding ${proposal.to}…`
              : `Moving to ${proposal.to}…`
          : updating
            ? `Updated ${proposal.to}'s settings`
            : creating
              ? proposal.move
                ? `Added ${proposal.to} and moved this thread there. Its rules and memory apply from your next message`
                : `Added ${proposal.to} to your workspaces`
              : `Working in ${proposal.to}. Its rules and memory apply from your next message`}
      </ProposalNote>
    );
  }

  const trimmedName = name.trim() || proposal.to;
  const canMove = creating && Boolean(proposal.canMove);

  const choices: Choice[] = updating
    ? [
        {label: 'Save changes', approved: true},
        {label: "Don't change", approved: false},
      ]
    : creating
      ? [
          ...(canMove && proposal.move
            ? [
                {
                  label: `Add ${trimmedName} and move this thread there`,
                  approved: true,
                  move: true,
                },
                {
                  label: `Add ${trimmedName}`,
                  description: `Stay in ${proposal.from}`,
                  approved: true,
                  move: false,
                },
              ]
            : [
                {
                  label: `Add ${trimmedName}`,
                  description: canMove ? `Stay in ${proposal.from}` : undefined,
                  approved: true,
                  move: false,
                },
                ...(canMove
                  ? [
                      {
                        label: `Add ${trimmedName} and move this thread there`,
                        approved: true,
                        move: true,
                      },
                    ]
                  : []),
              ]),
          {label: "Don't add", approved: false},
        ]
      : [
          {label: `Move to ${proposal.to}`, approved: true},
          {label: `Stay in ${proposal.from}`, approved: false},
        ];

  const at = Math.min(cursor, choices.length - 1);

  const pick = async (c: Choice) => {
    if (busy) return;
    setBusy(true);
    const revised =
      creating &&
      c.approved &&
      (trimmedName !== proposal.to ||
        Boolean(c.move) !== Boolean(proposal.move))
        ? {...proposal, to: trimmedName, move: Boolean(c.move)}
        : undefined;

    await onAnswer(c.approved, revised).catch(() => setBusy(false));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (busy) return;

    if (e.target instanceof HTMLInputElement) {
      if (e.key === 'Enter') {
        e.preventDefault();
        void pick(choices[at]!);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        card.current?.focus({preventScroll: true});
        setCursor(Math.min(choices.length - 1, at + 1));
      }

      return;
    }

    if (e.key === 'ArrowDown') setCursor(Math.min(choices.length - 1, at + 1));
    else if (e.key === 'ArrowUp') setCursor(Math.max(0, at - 1));
    else if (e.key === 'Enter') void pick(choices[at]!);
    else return;
    e.preventDefault();
  };

  const sources = [
    ...proposal.folders,
    ...(proposal.repos ?? []).map(r =>
      r.branch ? `${r.url} (${r.branch})` : r.url,
    ),
  ];

  return (
    <div
      ref={card}
      role="presentation"
      tabIndex={-1}
      onKeyDown={onKeyDown}
      className="flex flex-col overflow-hidden rounded-(--radius-card) border border-hairline bg-surface shadow-(--shadow-md) outline-none"
    >
      <div className="flex flex-col gap-0.5 px-4 pt-3.5 pb-1">
        <h3 className="type-body text-pretty text-ink">
          {updating
            ? `Update ${proposal.from}'s settings?`
            : creating
              ? `Add ${trimmedName} as a workspace?`
              : `Move this thread to ${proposal.to}?`}
        </h3>
        {!updating && (
          <p
            className="min-w-0 truncate type-small text-muted-soft"
            title={sources.join('\n')}
          >
            {proposal.folders.length > 0 ? 'In ' : 'From '}
            <span className="font-mono text-muted-ink">
              {sources.join(', ')}
            </span>
          </p>
        )}
        {proposal.reason && (
          <p className="type-small text-pretty text-muted-soft">
            {proposal.reason}
          </p>
        )}
        {creating && (
          <label className="mt-1.5 flex items-center gap-2 type-small text-muted-soft">
            <span className="shrink-0">Name</span>
            <input
              dir="auto"
              type="text"
              value={name}
              disabled={busy}
              maxLength={200}
              onChange={e => setName(e.target.value)}
              placeholder={proposal.to}
              aria-label="Workspace name"
              className="h-7 min-w-0 flex-1 rounded-(--radius-control) border border-hairline bg-surface-soft px-2 type-small text-ink outline-none focus:border-ink/40"
            />
          </label>
        )}
      </div>

      {updating && proposal.changes && proposal.changes.length > 0 && (
        <dl className="mx-3 mt-1.5 overflow-hidden rounded-(--radius-control) border border-hairline-soft bg-surface-soft">
          {proposal.changes.map(c => {
            const iconPreview =
              c.label === 'Icon' && proposal.update?.icon !== undefined;

            return (
              <div
                key={c.label}
                className="flex flex-col gap-0.5 border-t border-hairline-soft px-3 py-2 first:border-t-0"
              >
                <dt className="type-caption text-muted-soft">{c.label}</dt>
                {c.before !== undefined && (
                  <dd className="type-caption whitespace-pre-wrap text-muted-soft line-through">
                    {c.before}
                  </dd>
                )}
                {iconPreview ? (
                  <dd className="flex items-center gap-2 pt-0.5 type-small text-ink">
                    <ProjectTile
                      icon={proposal.update?.icon ?? undefined}
                      size={28}
                    />
                    <span className="min-w-0 truncate">{c.after}</span>
                  </dd>
                ) : (
                  <dd className="type-small whitespace-pre-wrap text-ink">
                    {c.after}
                  </dd>
                )}
              </div>
            );
          })}
        </dl>
      )}

      <div className="flex flex-col p-1.5">
        {choices.map((c, n) => (
          <button
            key={c.label}
            type="button"
            disabled={busy}
            onMouseMove={() => setCursor(n)}
            onClick={() => void pick(c)}
            className={cn(
              'flex min-h-8 min-w-0 items-center gap-2.5 rounded-(--radius-control) px-2.5 py-1.5 text-left type-small outline-none',
              n === at && CURSOR,
            )}
          >
            <span
              aria-hidden
              className="size-3.5 shrink-0 rounded-full border border-muted-soft/60"
            />
            <span className="min-w-0 shrink-0 truncate text-ink">
              {c.label}
            </span>
            <span className="ml-auto min-w-0 truncate text-muted-soft">
              {busy && n === at ? <SpinnerIcon size={12} /> : c.description}
            </span>
          </button>
        ))}
      </div>

      <div className="flex h-10 items-center gap-3 border-t border-hairline-soft bg-surface-soft px-4 type-caption text-muted-soft">
        <span className="flex items-center gap-1">
          <Kbd>↑↓</Kbd> Move
        </span>
        <span className="flex items-center gap-1">
          <Kbd>↵</Kbd> Pick
        </span>
        {!creating && !updating && (
          <span className="ml-auto">Asked once in this thread</span>
        )}
      </div>
    </div>
  );
}
