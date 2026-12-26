import type {Project, ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {ChevronLeftIcon, PlusIcon, SettingsIcon} from 'lucide-react';
import {memo, useMemo} from 'react';

import {ComposeIcon} from '@/components/icons';
import {ProjectTile} from '@/features/projects';
import {sideNeed} from '@/features/sidebar/thread-needs';

import {SectionHeader, ThreadOriginFilter} from './mobile-primitives';
import {MobileThreadRow} from './mobile-rows';
import {partitionThreads, type ThreadOrigin} from './mobile-types';

/**
 * Native mobile workspace detail screen.
 * Replaces the desktop sidebar ProjectColumn (which had duplicate headers,
 * duplicate Cloud/Local toggles, and hover-only actions) with touch-first rows.
 */
export const MobileProjectDetailView = memo(function MobileProjectDetailView({
  project,
  threads,
  worktreeNameById,
  isCloudOnly,
  origin,
  onOriginChange,
  onBack,
  onEditProject,
  onNewThread,
  onOpenThread,
  onThreadActions,
}: {
  project: Project;
  threads: ThreadSummary[];
  worktreeNameById: Map<string, string>;
  isCloudOnly: boolean;
  origin: ThreadOrigin;
  onOriginChange: (origin: ThreadOrigin) => void;
  onBack: () => void;
  onEditProject?: () => void;
  onNewThread: () => void;
  onOpenThread: (threadId: string) => void;
  onThreadActions?: (thread: ThreadSummary) => void;
}) {
  const {cloudThreads, localThreads, visibleThreads} = useMemo(() => {
    const cloud: ThreadSummary[] = [];
    const local: ThreadSummary[] = [];

    for (const t of threads) {
      if (t.archivedAt) continue;
      if (t.placement === 'cloud') cloud.push(t);
      else local.push(t);
    }

    const visible = !isCloudOnly
      ? threads.filter(t => !t.archivedAt)
      : origin === 'cloud'
        ? cloud
        : local;

    return {cloudThreads: cloud, localThreads: local, visibleThreads: visible};
  }, [threads, isCloudOnly, origin]);

  const {attention, recent} = useMemo(
    () => partitionThreads(visibleThreads),
    [visibleThreads],
  );

  const cloudNeed = useMemo(() => sideNeed(cloudThreads), [cloudThreads]);
  const localNeed = useMemo(() => sideNeed(localThreads), [localThreads]);

  return (
    <div className="flex h-full flex-col bg-surface">
      <header className="flex shrink-0 items-center gap-1 border-b border-hairline-soft bg-surface/95 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2 backdrop-blur-md">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to workspaces"
          className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted-ink transition-colors hover:bg-floor hover:text-ink active:bg-floor-hover"
        >
          <ChevronLeftIcon size={20} strokeWidth={2} />
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <ProjectTile icon={project.icon} size={26} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-[16px] font-semibold tracking-[-0.015em] text-ink">
              {project.name}
            </h1>
            <span className="block text-[11.5px] text-muted-ink">
              {visibleThreads.length}{' '}
              {visibleThreads.length === 1 ? 'thread' : 'threads'}
            </span>
          </div>
        </div>

        {onEditProject && (
          <button
            type="button"
            onClick={onEditProject}
            aria-label="Workspace settings"
            className="flex size-10 shrink-0 items-center justify-center rounded-full text-muted-ink transition-colors hover:bg-floor hover:text-ink active:bg-floor-hover"
          >
            <SettingsIcon size={17} strokeWidth={1.9} />
          </button>
        )}

        <button
          type="button"
          onClick={onNewThread}
          aria-label={`New thread in ${project.name}`}
          className="mr-1 flex size-9 shrink-0 items-center justify-center rounded-full bg-ink text-surface transition-opacity active:opacity-80"
        >
          <ComposeIcon size={15} />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain pb-[max(1.5rem,env(safe-area-inset-bottom))]">
        {isCloudOnly && (
          <div className="px-4 pt-3 pb-1.5">
            <ThreadOriginFilter
              origin={origin}
              cloudCount={cloudThreads.length}
              localCount={localThreads.length}
              cloudDot={cloudNeed?.dot ?? null}
              localDot={localNeed?.dot ?? null}
              onChange={onOriginChange}
            />
          </div>
        )}

        {visibleThreads.length === 0 ? (
          <div className="flex flex-col items-start gap-2.5 px-4 py-10">
            <p className="type-small text-muted-ink">
              {isCloudOnly && origin === 'local'
                ? 'No local threads synced for this workspace yet.'
                : 'No threads in this workspace yet.'}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {(!isCloudOnly || origin === 'cloud') && (
                <button
                  type="button"
                  onClick={onNewThread}
                  className="flex min-h-[38px] items-center gap-1.5 rounded-[var(--radius-control)] bg-ink px-4 py-1.5 text-[12.5px] font-medium text-surface transition-colors hover:bg-ink/85"
                >
                  <PlusIcon size={14} />
                  <span>New thread</span>
                </button>
              )}
              {isCloudOnly && origin === 'cloud' && localThreads.length > 0 && (
                <button
                  type="button"
                  onClick={() => onOriginChange('local')}
                  className="min-h-[38px] rounded-[var(--radius-control)] border border-hairline bg-surface px-3.5 py-1.5 text-[12.5px] font-medium text-ink transition-colors hover:bg-floor-hover"
                >
                  View {localThreads.length}{' '}
                  {localThreads.length === 1 ? 'local thread' : 'local threads'}
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col pt-1">
            {attention.length > 0 && (
              <section className="mb-1">
                <SectionHeader
                  label="Needs attention"
                  count={attention.length}
                />
                <div className="flex flex-col">
                  {attention.map((t, i) => (
                    <MobileThreadRow
                      key={t.id}
                      thread={t}
                      project={project}
                      worktreeName={
                        t.worktreeId
                          ? worktreeNameById.get(t.worktreeId)
                          : undefined
                      }
                      showProject={false}
                      readOnly={isCloudOnly && t.placement !== 'cloud'}
                      divider={i < attention.length - 1}
                      onOpen={onOpenThread}
                      onActions={onThreadActions}
                    />
                  ))}
                </div>
              </section>
            )}

            {recent.length > 0 && (
              <section>
                <SectionHeader label="Threads" count={recent.length} />
                <div className="flex flex-col">
                  {recent.map((t, i) => (
                    <MobileThreadRow
                      key={t.id}
                      thread={t}
                      project={project}
                      worktreeName={
                        t.worktreeId
                          ? worktreeNameById.get(t.worktreeId)
                          : undefined
                      }
                      showProject={false}
                      readOnly={isCloudOnly && t.placement !== 'cloud'}
                      divider={i < recent.length - 1}
                      onOpen={onOpenThread}
                      onActions={onThreadActions}
                    />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
