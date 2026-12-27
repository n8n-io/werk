import type {Bot} from '@n8n-werk/protocol/host-api/bots';
import type {AppState} from '@n8n-werk/protocol/host-api/types';
import {CpuIcon, FolderIcon, LayersIcon, XIcon} from 'lucide-react';
import {type ReactNode, useMemo} from 'react';

import {
  type SettingsOption,
  SettingsSelect,
} from '@/components/settings-select';
import {BotFace} from '@/features/bots/bot-face';
import {ProjectGlyph} from '@/features/workspaces';
import {usdCents} from '@/lib/cost';

import {type Slice} from './aggregate';
import {KINDS, kindInfo, type UsageKind} from './kinds';

export function UsageFilterBar({
  projects,
  bots,
  models,
  kinds,
  workspaceProjects,
  workspaceBots,
  workspaceId,
  botId,
  modelName,
  kind,
  projectIcon,
  workspaceName,
  botName,
  renderBotFace,
  hasReset,
  onProjectChange,
  onBotChange,
  onModelChange,
  onKindChange,
  onReset,
}: {
  projects: readonly Slice[];
  bots: readonly Slice[];
  models: readonly Slice[];
  kinds: ReadonlyMap<UsageKind, {cost: number; calls: number}>;
  workspaceProjects: AppState['workspaces'];
  workspaceBots: readonly Bot[];
  workspaceId: string | null;
  botId: string | null;
  modelName: string | null;
  kind: UsageKind | null;
  projectIcon: (id: string) => AppState['workspaces'][number]['icon'];
  workspaceName: (id: string) => string;
  botName: (id: string) => string;
  renderBotFace: (id: string, size: number) => ReactNode;
  hasReset: boolean;
  onProjectChange: (workspaceId: string | null) => void;
  onBotChange: (botId: string | null) => void;
  onModelChange: (modelName: string | null) => void;
  onKindChange: (kind: UsageKind | null) => void;
  onReset: () => void;
}) {
  const projectOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: SettingsOption[] = [
      {
        value: 'all',
        label: 'All workspaces',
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
        label: p.name,
        icon: <ProjectGlyph icon={p.icon} size={12} />,
      });
    }

    return opts;
  }, [projects, workspaceProjects, projectIcon]);

  const botOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: SettingsOption[] = [
      {
        value: 'all',
        label: 'All bots',
        icon: <BotFace face={undefined} size={12} />,
      },
    ];

    for (const row of bots) {
      seen.add(row.id);
      opts.push({
        value: row.id,
        label: `${row.label} · ${usdCents(row.cost)}`,
        icon: renderBotFace(row.id, 12),
      });
    }

    for (const bot of workspaceBots) {
      if (seen.has(bot.id)) continue;
      seen.add(bot.id);
      opts.push({
        value: bot.id,
        label: bot.name,
        icon: renderBotFace(bot.id, 12),
      });
    }

    return opts;
  }, [bots, workspaceBots, renderBotFace]);

  const modelOptions = useMemo(() => {
    const opts: SettingsOption[] = [
      {value: 'all', label: 'All models', icon: <CpuIcon size={12} />},
      ...models.map(m => ({
        value: m.id,
        label: `${m.label} · ${usdCents(m.cost)}`,
        icon: <CpuIcon size={12} />,
      })),
    ];

    if (modelName && !models.some(m => m.id === modelName)) {
      opts.push({
        value: modelName,
        label: modelName,
        icon: <CpuIcon size={12} />,
      });
    }

    return opts;
  }, [models, modelName]);

  const kindOptions = useMemo(() => {
    const opts: SettingsOption[] = [
      {value: 'all', label: 'All call kinds', icon: <LayersIcon size={12} />},
    ];

    for (const info of KINDS) {
      const stat = kinds.get(info.id);
      if (!stat && kind !== info.id) continue;
      const Icon = info.icon;
      opts.push({
        value: info.id,
        label:
          stat != null ? `${info.label} · ${usdCents(stat.cost)}` : info.label,
        icon: <Icon size={12} />,
      });
    }

    return opts;
  }, [kinds, kind]);

  const activeKind = kind ? kindInfo(kind) : null;

  return (
    <div data-usage-filters className="flex flex-wrap items-center gap-1.5">
      <SettingsSelect
        small
        align="start"
        aria-label="Filter by workspace"
        heading="Workspace"
        label={workspaceId ? workspaceName(workspaceId) : 'All workspaces'}
        value={workspaceId ?? 'all'}
        onValueChange={val => onProjectChange(val === 'all' ? null : val)}
        options={projectOptions}
      />
      <SettingsSelect
        small
        align="start"
        aria-label="Filter by bot"
        heading="Bot"
        label={botId ? botName(botId) : 'All bots'}
        value={botId ?? 'all'}
        onValueChange={val => onBotChange(val === 'all' ? null : val)}
        options={botOptions}
      />
      <SettingsSelect
        small
        align="start"
        aria-label="Filter by model"
        heading="Model"
        label={modelName ?? 'All models'}
        value={modelName ?? 'all'}
        onValueChange={val => onModelChange(val === 'all' ? null : val)}
        options={modelOptions}
      />
      <SettingsSelect
        small
        align="start"
        aria-label="Filter by call kind"
        heading="Call kind"
        label={activeKind ? activeKind.label : 'All call kinds'}
        value={kind ?? 'all'}
        onValueChange={val =>
          onKindChange(val === 'all' ? null : (val as UsageKind))
        }
        options={kindOptions}
      />

      {hasReset && (
        <button
          type="button"
          onClick={onReset}
          className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-(--radius-control) px-2 type-caption font-medium text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
        >
          <XIcon size={11} />
          Reset
        </button>
      )}
    </div>
  );
}
