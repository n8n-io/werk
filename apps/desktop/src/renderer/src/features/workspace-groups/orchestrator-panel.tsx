import type {
  Project,
  Workspace,
  WorkspaceGroup,
  ThreadSummary,
} from '@n8n-werk/protocol/host-api/types';
import {usesProjectThreads} from '@n8n-werk/protocol/host-api/types';
import {
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  Clock3,
  GitBranch,
  SlidersHorizontal,
  CircleAlert,
} from 'lucide-react';
import {useState, type ReactNode} from 'react';

import {Button} from '@/components/ui/button';
import {Switch} from '@/components/ui/switch';
import {Tabs, TabsList, TabsTrigger, TabsContent} from '@/components/ui/tabs';
import type {TodosState} from '@/features/todos';
import type {Item} from '@/features/transcript/transcript-reducer';
import {orchestratorArchiveLabel} from '@/lib/archive-time';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {showNotice} from '@/lib/notify';

import {NewConversation} from './new-conversation';
import {ProjectPRs} from './project-prs';
import {useActivity} from './use-activity';
import {useProjectLinear} from './use-project-linear';
import {useProjectPrData} from './use-project-pr-data';

interface Props {
  project: Project;
  group: WorkspaceGroup;
  workspace: Workspace;
  thread: ThreadSummary;
  todos: TodosState;
  items: readonly Item[];
}

function Settings({project, group, workspace, thread}: Props): ReactNode {
  const [saving, setSaving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const earlier = workspace.threads
    .filter(
      t =>
        t.archivedAt &&
        t.id !== thread.id &&
        t.projectId === project.id &&
        t.orchestratorGroupId === group.id,
    )
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0));

  const prefs = group.orchestration ?? {
    autoReplies: true,
    askBeforeStart: true,
  };

  async function save(key: keyof typeof prefs, value: boolean) {
    setSaving(true);

    try {
      await host.setProjectOrchestration(project.id, group.id, {
        ...prefs,
        [key]: value,
      });
    } catch (err) {
      showNotice({tone: 'error', title: ipcErrorMessage(err)});
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5 p-3">
      {(
        [
          [
            'autoReplies',
            'Allow automatic replies',
            'The orchestrator and its direct children can exchange messages and results without asking.',
          ],
          [
            'askBeforeStart',
            'Ask before starting threads',
            'Review the plan before the orchestrator starts threads.',
          ],
        ] as const
      ).map(([key, title, copy]) => (
        <div key={key}>
          <label className="flex items-center justify-between gap-2 font-medium">
            {title}
            <Switch
              disabled={saving}
              checked={prefs[key]}
              onCheckedChange={value => void save(key, value)}
            />
          </label>
          <p className="mt-1 type-caption text-muted-ink">{copy}</p>
        </div>
      ))}
      <p className="type-caption text-muted-ink">
        Only for {group.name}. Other tool approvals do not change.
      </p>
      <div className="space-y-1 border-t border-hairline-soft pt-4">
        <div className="font-medium">Conversation</div>
        {thread.archivedAt ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              void host
                .openProjectOrchestrator(project.id, group.id)
                .catch(err =>
                  showNotice({tone: 'error', title: ipcErrorMessage(err)}),
                )
            }
          >
            Open current conversation
          </Button>
        ) : (
          <>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setRestarting(true)}
            >
              New conversation
            </Button>
            <p className="type-caption text-muted-ink">
              Archives this conversation and starts an empty one.
            </p>
          </>
        )}
        {earlier.map(t => (
          <button
            key={t.id}
            type="button"
            className="block w-full cursor-pointer truncate rounded-md px-2 py-1.5 text-left type-caption text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
            onClick={() => void host.openThread(t.id)}
          >
            {orchestratorArchiveLabel(t.archivedAt!)}
          </button>
        ))}
      </div>
      {restarting && (
        <NewConversation
          projectId={project.id}
          groupId={group.id}
          onClose={() => setRestarting(false)}
        />
      )}
    </div>
  );
}

function Tasks({project, group, workspace, todos}: Props): ReactNode {
  const linear = useProjectLinear(project, group, workspace.threads);
  const tasks =
    todos.snapshot?.tasks.filter(t => group.taskIds?.includes(t.id)) ?? [];

  const tickets = linear.plan?.tickets ?? [];

  return (
    <div className="space-y-1 p-2">
      {tasks.map(t => {
        const stateLabel =
          t.completed || t.dismissed
            ? 'Completed'
            : t.linkedThreadId
              ? 'In progress'
              : 'Open';

        const inner = (
          <>
            <div className="truncate">{t.title}</div>
            <div className="type-caption text-muted-ink">
              {stateLabel} · {t.source}
            </div>
          </>
        );

        return t.linkedThreadId ? (
          <button
            key={t.id}
            className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-floor-hover"
            onClick={() => void host.openThread(t.linkedThreadId!)}
          >
            {inner}
          </button>
        ) : (
          <div key={t.id} className="px-2 py-1.5">
            {inner}
          </div>
        );
      })}
      {tickets.map(t => (
        <div key={t.issue.id} className="px-2 py-1.5">
          <div className="truncate">{t.issue.title}</div>
          <div className="type-caption text-muted-ink">
            {t.issue.id} · {t.state}
          </div>
        </div>
      ))}
      {linear.error && (
        <p className="px-2 py-1.5 type-caption text-danger">{linear.error}</p>
      )}
      {!linear.error && !tasks.length && !tickets.length && (
        <p className="p-2 text-muted-ink">
          {linear.checking
            ? 'Loading tasks…'
            : group.taskIds?.length
              ? 'Linked tasks unavailable.'
              : 'No linked tasks. Add tasks on the project’s Tasks tab.'}
        </p>
      )}
    </div>
  );
}

function status(t: ThreadSummary, pr?: string) {
  if (t.status === 'waiting') return 'Needs input';
  if (t.status === 'running') return 'Working';
  if (t.failed) return 'Failed';
  if (t.interrupted) return 'Interrupted';
  if (pr === 'open') return 'Ready for review';
  if (pr === 'draft') return 'Draft PR';
  if (pr === 'merged') return 'Merged';

  return 'Idle';
}

function Planned({items}: Pick<Props, 'items'>): ReactNode {
  const pending = items.findLast(
    item => item.kind === 'approval' && item.status === 'pending',
  );

  if (pending?.kind !== 'approval' || pending.action.kind !== 'question')
    return null;
  const question = pending.action.questions[0];
  if (question?.type !== 'choice' || !question.threadPlan) return null;

  return question.options?.map(option => (
    <div className="flex items-start gap-2 px-2 py-2" key={option.label}>
      <CircleDashed size={15} className="mt-0.5 shrink-0 text-muted-ink" />
      <div className="min-w-0 flex-1">
        <div className="truncate">{option.label.replace(/^\d+\. /, '')}</div>
        <span className="type-caption text-muted-ink">Planned</span>
        {option.description?.split(': ')[0] && (
          <div className="flex items-center gap-1 type-caption text-muted-ink">
            <GitBranch size={12} className="shrink-0" />
            <span className="truncate">
              {option.description?.split(': ')[0]}
            </span>
          </div>
        )}
      </div>
    </div>
  ));
}

function Agents({project, group, workspace, thread, items}: Props): ReactNode {
  const trees = project.worktrees.filter(w => group.worktreeIds.includes(w.id));
  const {prs} = useProjectPrData(project.id, trees);
  const children = workspace.threads
    .filter(
      t =>
        !t.archivedAt &&
        t.projectId === project.id &&
        t.startedBy === thread.id &&
        (t.worktreeId
          ? group.worktreeIds.includes(t.worktreeId)
          : t.workspaceGroupId === group.id),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const {byId} = useActivity(
    project.id,
    group.id,
    children,
    children.length > 0,
  );

  if (
    !children.length &&
    !items.some(
      i =>
        i.kind === 'approval' &&
        i.status === 'pending' &&
        i.action.kind === 'question' &&
        i.action.questions[0]?.threadPlan,
    )
  )
    return (
      <p className="p-3 text-muted-ink">
        Ask the orchestrator to plan work. Child threads will appear here.
      </p>
    );

  return (
    <div className="p-1">
      {!usesProjectThreads(project) && <Planned items={items} />}
      {children.map(t => {
        const tree = trees.find(w => w.id === t.worktreeId);
        const pr = tree && prs[tree.id];
        const label = status(t, pr?.state);

        return (
          <button
            key={t.id}
            className="group flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-floor-hover"
            onClick={() => void host.openThread(t.id)}
          >
            <span className="mt-0.5 shrink-0">
              {t.status === 'waiting' ? (
                <Clock3 className="text-amber-500" size={15} />
              ) : t.status === 'running' ? (
                <CircleDashed size={15} className="text-blue-500" />
              ) : t.failed || t.interrupted ? (
                <CircleAlert size={15} className="text-red-500" />
              ) : (
                <CheckCircle2 size={15} className="text-emerald-500" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{t.title}</span>
              <span className="block type-caption text-muted-ink">
                {label}
                {pr && ' · #' + pr.number}
              </span>
              {tree?.repos[0]?.branch && (
                <span className="mt-1 flex items-center gap-1 type-caption text-muted-ink">
                  <GitBranch size={12} className="shrink-0" />
                  <span className="truncate">{tree?.repos[0]?.branch}</span>
                </span>
              )}
            </span>
            <ChevronRight
              size={14}
              className="mt-0.5 shrink-0 text-muted-soft transition-colors group-hover:text-ink"
            />
          </button>
        );
      })}
      {children.length > 0 && (
        <div className="mt-3 space-y-2 border-t border-hairline-soft px-2 pt-4">
          <div className="type-caption font-medium text-muted-ink">
            Activity
          </div>
          {children.slice(0, 5).map(t => (
            <p key={t.id} className="type-caption text-muted-ink">
              {new Date(t.updatedAt).toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              })}{' '}
              ·{' '}
              {byId.get(t.id)?.question?.prompt ??
                byId.get(t.id)?.outcome?.title ??
                t.title +
                  ' · ' +
                  status(
                    t,
                    t.worktreeId ? prs[t.worktreeId]?.state : undefined,
                  )}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

export function OrchestratorPanel(props: Props): ReactNode {
  const [settings, setSettings] = useState(false);
  const {group} = props;

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden type-body">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2 pb-1">
        <strong className="truncate">
          {settings ? 'Delegation settings' : group.name}
        </strong>
        <Button
          variant="ghost"
          size={settings ? 'sm' : 'icon-sm'}
          aria-label={settings ? 'Done' : 'Delegation settings'}
          onClick={() => setSettings(!settings)}
        >
          {settings ? 'Done' : <SlidersHorizontal size={15} />}
        </Button>
      </div>
      {settings ? (
        <Settings {...props} />
      ) : (
        <>
          <Tabs
            defaultValue="Agents"
            className="flex min-h-0 flex-1 flex-col gap-0"
          >
            <div className="shrink-0 border-b border-hairline-soft px-2">
              <TabsList variant="line" className="shrink-0">
                {(usesProjectThreads(props.project)
                  ? ['Agents', 'Tasks']
                  : ['Agents', 'Tasks', 'PRs']
                ).map(k => (
                  <TabsTrigger key={k} value={k}>
                    {k}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            <TabsContent
              value="Agents"
              className="min-h-0 flex-1 overflow-auto"
            >
              <Agents {...props} />
            </TabsContent>
            <TabsContent value="Tasks" className="min-h-0 flex-1 overflow-auto">
              <Tasks {...props} />
            </TabsContent>
            <TabsContent value="PRs" className="min-h-0 flex-1 overflow-auto">
              <ProjectPRs
                project={props.project}
                workspace={props.workspace}
                side
              />
            </TabsContent>
          </Tabs>
          <div className="mt-auto shrink-0 border-t border-hairline-soft p-2">
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 type-caption text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
              onClick={() => setSettings(true)}
            >
              <SlidersHorizontal size={13} className="shrink-0" />
              <span className="truncate">
                Automatic replies{' '}
                {group.orchestration?.autoReplies === false ? 'off' : 'on'}
              </span>
            </button>
          </div>
        </>
      )}
    </section>
  );
}
