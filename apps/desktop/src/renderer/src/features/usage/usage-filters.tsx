import type {Workspace} from '@n8n-loop/protocol/host-api/types';
import {CpuIcon, FolderIcon, XIcon} from 'lucide-react';
import {type ReactNode, useMemo} from 'react';

import {
  type SettingsOption,
  SettingsSelect,
} from '@/components/settings-select';
import {ProjectGlyph} from '@/features/projects';
import {usdCents} from '@/lib/cost';

import {hasActiveFilters, type Slice} from './aggregate';
import {kindInfo, type UsageKind} from './kinds';

export function FilterChip({
  icon,
  label,
  clearLabel,
  onClear,
}: {
  icon?: ReactNode;
  label: string;
  clearLabel: string;
  onClear: () => void;
}) {
  return (
    <span className="inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-(--radius-control) border border-hairline-soft bg-surface-card pr-1 pl-2 type-caption text-ink">
      {icon}
      <span className="max-w-[160px] truncate">{label}</span>
      <button
        type="button"
        aria-label={clearLabel}
        onClick={onClear}
        className="flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
      >
        <XIcon size={10} />
      </button>
    </span>
  );
}

export function UsageFilterBar({
  projects,
  models,
  workspaceProjects,
  projectId,
  botId,
  modelName,
  kind,
  projectIcon,
  projectName,
  botName,
  renderBotFace,
  onProjectChange,
  onClearBot,
  onModelChange,
  onClearKind,
  onClearAll,
}: {
  projects: readonly Slice[];
  models: readonly Slice[];
  workspaceProjects: Workspace['projects'];
  projectId: string | null;
  botId: string | null;
  modelName: string | null;
  kind: UsageKind | null;
  projectIcon: (id: string) => Workspace['projects'][number]['icon'];
  projectName: (id: string) => string;
  botName: (id: string) => string;
  renderBotFace: (id: string, size: number) => ReactNode;
  onProjectChange: (projectId: string | null) => void;
  onClearBot: () => void;
  onModelChange: (modelName: string | null) => void;
  onClearKind: () => void;
  onClearAll: () => void;
}) {
  const projectOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: SettingsOption[] = [
      {
        value: 'all',
        label: 'All projects',
        icon: <FolderIcon size={12} />,
      },
    ];

    for (const p of projects) {
      seen.add(p.id);
      opts.push({
        value: p.id,
        label: `${p.label} · ${usdCents(p.cost)}`,
        icon: <ProjectGlyph icon={projectIcon(p.id)} size={12} />,
      });
    }

    for (const p of workspaceProjects) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      opts.push({
        value: p.id,
        label: `${p.name} · $0.00`,
        icon: <ProjectGlyph icon={p.icon} size={12} />,
      });
    }

    if (projectId && !seen.has(projectId)) {
      opts.push({
        value: projectId,
        label: `${projectName(projectId)} · $0.00`,
        icon: <ProjectGlyph icon={projectIcon(projectId)} size={12} />,
      });
    }

    return opts;
  }, [projects, workspaceProjects, projectId, projectIcon, projectName]);

  const modelOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: SettingsOption[] = [
      {
        value: 'all',
        label: 'All models',
        icon: <CpuIcon size={12} />,
      },
    ];

    for (const m of models) {
      seen.add(m.id);
      opts.push({
        value: m.id,
        label: `${m.label} · ${usdCents(m.cost)}`,
        icon: <CpuIcon size={12} />,
      });
    }

    if (modelName && !seen.has(modelName)) {
      opts.push({
        value: modelName,
        label: `${modelName} · $0.00`,
        icon: <CpuIcon size={12} />,
      });
    }

    return opts;
  }, [models, modelName]);

  const activeKind = kind ? kindInfo(kind) : null;
  const anyActive = hasActiveFilters({projectId, botId, modelName, kind});
  const selectedProjectLabel = projectId
    ? projectName(projectId)
    : 'All projects';

  const selectedModelLabel = modelName ?? 'All models';

  return (
    <div
      data-usage-filters
      className="flex min-w-0 flex-wrap items-center gap-1.5"
    >
      <SettingsSelect
        small
        align="start"
        aria-label="Filter by project"
        heading="Project"
        label={selectedProjectLabel}
        value={projectId ?? 'all'}
        onValueChange={val => onProjectChange(val === 'all' ? null : val)}
        options={projectOptions}
      />

      <SettingsSelect
        small
        align="start"
        aria-label="Filter by model"
        heading="Model"
        label={selectedModelLabel}
        value={modelName ?? 'all'}
        onValueChange={val => onModelChange(val === 'all' ? null : val)}
        options={modelOptions}
      />

      {botId && (
        <FilterChip
          icon={renderBotFace(botId, 12)}
          label={botName(botId)}
          clearLabel="Clear bot filter"
          onClear={onClearBot}
        />
      )}

      {activeKind && (
        <FilterChip
          icon={
            <activeKind.icon size={12} className="shrink-0 text-muted-ink" />
          }
          label={activeKind.label}
          clearLabel="Clear call kind filter"
          onClear={onClearKind}
        />
      )}

      {anyActive && (
        <button
          type="button"
          onClick={onClearAll}
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-(--radius-control) px-2 type-caption font-medium text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
        >
          <XIcon size={11} />
          Clear filters
        </button>
      )}
    </div>
  );
}
