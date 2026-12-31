import type {
  BranchPr,
  LinearIssue,
  LinkedTask,
  ThreadSummary,
  ThreadTaskLink,
} from '@n8n-werk/protocol/host-api/types';
import {
  ArrowUpRightIcon,
  ClockIcon,
  Link2OffIcon,
  MessageSquareIcon,
  PlusIcon,
} from 'lucide-react';
import {type ReactNode, useState} from 'react';

import {MoreIcon} from '@/components/icons';
import {Markdown} from '@/components/markdown';
import {PanelAction, PanelHeader} from '@/components/panel-header';
import {type IconSource, SourceIcon} from '@/components/source-icons';
import {Badge} from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {PrStateIcon} from '@/features/sidebar/pr-mark';
import {cachedWorktreePrs} from '@/features/sidebar/use-worktree-status';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';

import {activeThreadLinks, linkedTaskKey, sourceLabel} from './issue-link';
import {IssueLinkDialog} from './issue-link-dialog';
import {StatusIcon} from './linear';
import {useWorkspaceIssues} from './use-project-issues';

/**
 * The right panel's Linked items tab: every issue or task linked to the open thread, rendered with one consistent
 * anatomy across Linear, Plain, and other task sources.
 */
export function IssuePanel({thread}: {thread: ThreadSummary}): ReactNode {
  const id = thread.issue?.id ?? null;
  const taskLinks = activeThreadLinks(thread);
  const totalCount = (id ? 1 : 0) + taskLinks.length;
  const hasAny = totalCount > 0;
  const issues = useWorkspaceIssues(
    thread.workspaceId,
    thread.placement,
    [thread],
    hasAny,
    // The project's read skips archived threads, so an archived one asks for its linked tasks itself.
    thread.archivedAt ? `thread:${thread.id}` : null,
  );

  const [changing, setChanging] = useState(false);
  if (!hasAny) return null;

  const issue = id ? issues?.issues[id] : undefined;

  // Read when shown, not watched: the sidebar keeps it fresh, and the panel draws again as the issue's data lands.
  const pr = thread.worktreeId
    ? cachedWorktreePrs(thread.workspaceId, thread.placement)[thread.worktreeId]
    : null;

  const unlinkLinear = () =>
    void host
      .setThreadIssue(thread.id, null)
      .catch((err: unknown) => notify(ipcErrorMessage(err), 'error'));

  const unlinkTask = (link: ThreadTaskLink) =>
    void host
      .unlinkThreadTask(thread.id, link.source, link.id)
      .catch((err: unknown) => notify(ipcErrorMessage(err), 'error'));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title={
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-[13px] font-semibold text-ink">
              Linked tasks
            </span>
            {totalCount > 1 && (
              <span className="font-mono text-[11px] text-muted-soft">
                {totalCount}
              </span>
            )}
          </span>
        }
        actions={
          <div className="flex items-center gap-0.5">
            <PanelAction
              aria-label="Link task"
              title="Link task…"
              onClick={() => setChanging(true)}
            >
              <PlusIcon size={14} />
            </PanelAction>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <PanelAction
                    aria-label="Linked task actions"
                    title="Linked task actions"
                  />
                }
              >
                <MoreIcon size={14} />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                sideOffset={6}
                className="min-w-52"
              >
                <DropdownMenuItem
                  icon={<PlusIcon size={13} />}
                  onClick={() => setChanging(true)}
                >
                  Link task…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {totalCount === 1 && id && (
                  <DropdownMenuItem
                    variant="destructive"
                    icon={<Link2OffIcon size={13} />}
                    onClick={unlinkLinear}
                  >
                    Unlink {id}
                  </DropdownMenuItem>
                )}
                {totalCount === 1 && !id && taskLinks[0] && (
                  <DropdownMenuItem
                    variant="destructive"
                    icon={<Link2OffIcon size={13} />}
                    onClick={() => unlinkTask(taskLinks[0]!)}
                  >
                    <span className="max-w-44 truncate">
                      Unlink{' '}
                      {issues?.linkedTasks?.[
                        linkedTaskKey(taskLinks[0].source, taskLinks[0].id)
                      ]?.key ??
                        taskLinks[0].key ??
                        taskLinks[0].id}
                    </span>
                  </DropdownMenuItem>
                )}
                {totalCount > 1 && (
                  <DropdownMenuSub>
                    <DropdownMenuSubTrigger icon={<Link2OffIcon size={13} />}>
                      Unlink task
                    </DropdownMenuSubTrigger>
                    <DropdownMenuSubContent className="min-w-44">
                      {id && (
                        <DropdownMenuItem
                          variant="destructive"
                          icon={
                            <SourceIcon
                              source="linear"
                              size={12}
                              className="shrink-0"
                            />
                          }
                          onClick={unlinkLinear}
                        >
                          <span className="font-mono text-[11px]">{id}</span>
                        </DropdownMenuItem>
                      )}
                      {taskLinks.map(link => {
                        const resolved =
                          issues?.linkedTasks?.[
                            linkedTaskKey(link.source, link.id)
                          ];

                        const key =
                          resolved?.key ??
                          resolved?.title ??
                          link.key ??
                          link.id;

                        return (
                          <DropdownMenuItem
                            key={`${link.source}:${link.id}`}
                            variant="destructive"
                            icon={
                              <SourceIcon
                                source={link.source}
                                size={12}
                                className="shrink-0"
                              />
                            }
                            onClick={() => unlinkTask(link)}
                          >
                            <span className="max-w-40 truncate font-mono text-[11px]">
                              {key}
                            </span>
                          </DropdownMenuItem>
                        );
                      })}
                    </DropdownMenuSubContent>
                  </DropdownMenuSub>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-3 pb-6">
        {id && (
          <LinkedItemFrame
            source="linear"
            sourceName="Linear"
            itemKey={id}
            url={issue?.url}
            separated={false}
          >
            {issue ? (
              <LinearIssueBody issue={issue} pr={pr ?? null} />
            ) : (
              <p className="type-small text-muted-soft">
                {!issues
                  ? 'Loading task…'
                  : !issues.connected
                    ? "Linear isn't connected, so this task can't be read."
                    : `${id} wasn't found in Linear.`}
              </p>
            )}
          </LinkedItemFrame>
        )}
        {taskLinks.map((link, idx) => {
          const task =
            issues?.linkedTasks?.[linkedTaskKey(link.source, link.id)];

          const key = task?.key ?? link.key ?? link.id;
          const label = sourceLabel(link.source);

          return (
            <LinkedItemFrame
              key={`${link.source}:${link.id}`}
              source={link.source}
              sourceName={label}
              itemKey={key}
              url={task?.url}
              separated={Boolean(id) || idx > 0}
            >
              {!task ? (
                <p className="type-small text-muted-soft">
                  {!issues
                    ? 'Loading task…'
                    : link.source === 'local'
                      ? `Couldn't load task ${key}.`
                      : `${label} isn't connected, or ${key} couldn't be loaded.`}
                </p>
              ) : (
                <LinkedTaskBody task={task} />
              )}
            </LinkedItemFrame>
          );
        })}
      </div>
      {changing && (
        <IssueLinkDialog
          threadId={thread.id}
          current={id}
          open
          onOpenChange={setChanging}
        />
      )}
    </div>
  );
}

/** Shared wrapper for every linked item so Linear, Plain, and other sources have the exact same header & rhythm. */
function LinkedItemFrame({
  source,
  sourceName,
  itemKey,
  url,
  separated,
  children,
}: {
  source: IconSource;
  sourceName: string;
  itemKey: string;
  url?: string;
  separated: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <section
      className={separated ? 'mt-5 border-t border-hairline-soft pt-4' : ''}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <SourceIcon source={source} size={13} className="shrink-0" />
          <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-muted-soft">
            {sourceName}
          </span>
          <span className="truncate font-mono text-[11px] text-muted-soft">
            {itemKey}
          </span>
        </div>
        {url && (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${itemKey} in ${sourceName}`}
            title={`Open in ${sourceName}`}
            className="flex size-5 items-center justify-center rounded-(--radius-xs) text-muted-soft transition-colors hover:bg-floor-hover hover:text-ink"
          >
            <ArrowUpRightIcon size={12} />
          </a>
        )}
      </div>
      {children}
    </section>
  );
}

function SectionHeading({children}: {children: ReactNode}): ReactNode {
  return (
    <h3 className="mb-2 text-[10px] font-semibold uppercase tracking-[0.06em] text-muted-soft">
      {children}
    </h3>
  );
}

function LinearIssueBody({
  issue,
  pr,
}: {
  issue: LinearIssue;
  pr: BranchPr | null;
}): ReactNode {
  const noPriority = !issue.priority || /^no priority$/i.test(issue.priority);

  return (
    <>
      <h2 className="type-body-strong text-ink">{issue.title}</h2>

      <div className="mt-2.5 grid grid-cols-[72px_1fr] gap-x-2 type-caption">
        <Field label="Status">
          <StatusIcon status={issue.status} size={13} />
          <span className="truncate">{issue.status.name}</span>
        </Field>
        <Field label="Assignee">
          {issue.assignee ? (
            <>
              <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-selected text-[8.5px] font-semibold text-ink">
                {initials(issue.assignee)}
              </span>
              <span className="truncate">{issue.assignee}</span>
            </>
          ) : (
            <span className="text-muted-ink">No assignee</span>
          )}
        </Field>
        {!noPriority && (
          <Field label="Priority">
            <span className="truncate">{issue.priority}</span>
          </Field>
        )}
        <Field label="Labels">
          {issue.labels.length ? (
            <span className="flex flex-wrap items-center gap-1">
              {issue.labels.map(l => (
                <Badge
                  key={l}
                  variant="outline"
                  className="h-5 rounded-(--radius-chip) border-hairline-soft px-2 text-[11px] font-normal text-muted-ink"
                >
                  {l}
                </Badge>
              ))}
            </span>
          ) : (
            <span className="text-muted-ink">None</span>
          )}
        </Field>
      </div>

      {pr && (
        <section className="mt-4">
          <SectionHeading>Pull request</SectionHeading>
          <a
            href={pr.url}
            target="_blank"
            rel="noreferrer"
            title={`#${pr.number} · ${pr.title} · Open on GitHub`}
            className="-mx-2 flex h-7 items-center gap-2 rounded-(--radius-sm) px-2 text-[12px] hover:bg-floor-hover"
          >
            <PrStateIcon state={pr.state} />
            <span className="shrink-0 font-mono text-[11px] text-muted-soft">
              #{pr.number}
            </span>
            <span className="min-w-0 flex-1 truncate text-ink">{pr.title}</span>
          </a>
        </section>
      )}

      <section className="mt-4">
        <SectionHeading>Description</SectionHeading>
        {issue.description?.trim() ? (
          <div className="text-[12.5px] leading-[1.55] text-body [--text-h3-size:13px]">
            <Markdown text={issue.description} skipHtml />
          </div>
        ) : (
          <p className="type-small text-muted-soft">No description.</p>
        )}
      </section>
    </>
  );
}

function LinkedTaskBody({task}: {task: LinkedTask}): ReactNode {
  const plain = task.plain;

  return (
    <>
      <h2 className="type-body-strong text-ink">{task.title}</h2>

      <div className="mt-2.5 grid grid-cols-[72px_1fr] gap-x-2 type-caption">
        {task.status && (
          <Field label="Status">
            <StatusIcon status={task.status} size={13} />
            <span className="truncate">{task.status.name}</span>
          </Field>
        )}
        {plain?.customerName && (
          <Field label="Customer">
            <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-selected text-[8.5px] font-semibold text-ink">
              {initials(plain.customerName)}
            </span>
            <span className="truncate">{plain.customerName}</span>
            {plain.tier && (
              <Badge
                variant="outline"
                className="h-4.5 rounded-(--radius-chip) border-hairline-soft px-1.5 text-[10px] font-normal text-muted-ink"
              >
                {plain.tier}
              </Badge>
            )}
          </Field>
        )}
        {plain?.companyName && (
          <Field label="Company">
            <span className="truncate">{plain.companyName}</span>
          </Field>
        )}
        {task.assignee && (
          <Field label="Assignee">
            <span className="flex size-4 shrink-0 items-center justify-center rounded-full bg-selected text-[8.5px] font-semibold text-ink">
              {initials(task.assignee)}
            </span>
            <span className="truncate">{task.assignee}</span>
          </Field>
        )}
        {task.priority && (
          <Field label="Priority">
            <span className="truncate">{task.priority}</span>
          </Field>
        )}
        {plain?.sla && (
          <Field label="SLA">
            <ClockIcon size={12} className="shrink-0 text-muted-soft" />
            <span className="truncate text-ink">{plain.sla}</span>
          </Field>
        )}
        {plain?.channel && (
          <Field label="Channel">
            <MessageSquareIcon size={12} className="shrink-0 text-muted-soft" />
            <span className="truncate">{plain.channel}</span>
          </Field>
        )}
      </div>

      {plain?.latestMessage && (
        <section className="mt-4">
          <SectionHeading>Latest message</SectionHeading>
          <div className="rounded-(--radius-sm) border border-hairline-soft bg-surface-soft p-2.5">
            {(plain.latestMessageAuthor || plain.latestMessageAt) && (
              <div className="mb-1 flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate font-medium text-ink">
                  {plain.latestMessageAuthor ?? 'Customer'}
                </span>
                {plain.latestMessageAt && (
                  <span className="shrink-0 text-muted-soft">
                    {plain.latestMessageAt}
                  </span>
                )}
              </div>
            )}
            <p className="line-clamp-4 text-[12px] leading-[1.45] text-body">
              {plain.latestMessage}
            </p>
          </div>
        </section>
      )}
      {!plain?.latestMessage && task.notes?.trim() && (
        <section className="mt-4">
          <SectionHeading>Description</SectionHeading>
          <div className="text-[12.5px] leading-[1.55] text-body [--text-h3-size:13px]">
            <Markdown text={task.notes} skipHtml />
          </div>
        </section>
      )}
    </>
  );
}

/** One property line: a quiet label column and its value. */
function Field({label, children}: {label: string; children: ReactNode}) {
  return (
    <>
      <span className="flex h-6 items-center text-muted-soft">{label}</span>
      <span className="flex h-6 min-w-0 items-center gap-1.5 text-ink">
        {children}
      </span>
    </>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0]!.toUpperCase())
    .join('');
