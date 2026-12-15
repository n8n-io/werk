import type {AppSettings} from '@n8n-loop/protocol/host-api/types';
import {ChevronRightIcon} from 'lucide-react';

import {ModelEffortPicker} from '@/components/model-effort-picker';
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from '@/components/settings-group';

import type {Save} from './agent-tab';

/** Set the thread model first. Show task overrides on request. */
export function TaskModels({
  settings,
  onSave,
}: {
  settings: AppSettings;
  onSave: Save;
}) {
  const overrides = [
    settings.smallModelId,
    settings.observerModelId,
    settings.subagentModelId,
    settings.decisionModelId,
  ].filter(Boolean).length;

  return (
    <SettingsSection
      title="Default models"
      hint="You can change the model in each thread."
    >
      <SettingsCard>
        <TaskModelRow
          name="New threads"
          detail="This model applies to new threads in all workspaces."
          value={settings.defaultModelId}
          settings={settings}
          onChange={id =>
            id ? onSave({defaultModelId: id}) : Promise.resolve()
          }
        />
        <details className="group/tasks border-t border-hairline-soft">
          <summary className="flex cursor-pointer list-none items-center gap-2 py-3.5 type-small font-medium text-ink">
            <ChevronRightIcon className="size-3.5 text-muted-ink group-open/tasks:rotate-90" />
            Background tasks and subagents
            <span className="ml-auto font-normal text-muted-ink">
              {overrides ? overrides + ' custom' : 'Automatic'}
            </span>
          </summary>
          <TaskModelRow
            name="Small model"
            detail="Names new threads and runs short tasks."
            autoLabel="Automatic"
            autoDetail="Claude Haiku for Anthropic threads, GPT nano for OpenAI, else the thread's model."
            value={settings.smallModelId}
            settings={settings}
            onChange={id => onSave({smallModelId: id})}
          />
          <TaskModelRow
            name="Subagent model"
            detail="Runs tasks that the agent delegates."
            autoLabel="Same as thread"
            autoDetail="Subagents run on the model of the thread that started them."
            value={settings.subagentModelId}
            settings={settings}
            onChange={id => onSave({subagentModelId: id})}
          />
          <TaskModelRow
            name="Memory model"
            detail="Summarizes long threads for memory. A large context window helps."
            autoLabel="Same as small model"
            autoDetail="Uses the small model."
            value={settings.observerModelId}
            settings={settings}
            onChange={id => onSave({observerModelId: id})}
          />
          <TaskModelRow
            name="Decision model"
            detail="Checks if an action needs approval in Auto mode."
            autoLabel="Same as small model"
            autoDetail="Uses the small model."
            value={settings.decisionModelId}
            settings={settings}
            onChange={id => onSave({decisionModelId: id})}
          />
        </details>
      </SettingsCard>
    </SettingsSection>
  );
}

function TaskModelRow({
  name,
  detail,
  autoLabel,
  autoDetail,
  value,
  settings,
  onChange,
}: {
  name: string;
  detail: string;
  autoLabel?: string;
  autoDetail?: string;
  value: string | null;
  settings: AppSettings;
  onChange: (id: string | null) => Promise<void>;
}) {
  const chosen = settings.models.find(m => m.id === value);

  return (
    <SettingsRow
      title={name}
      description={chosen || !autoDetail ? detail : `${detail} ${autoDetail}`}
    >
      <ModelEffortPicker
        settings={settings}
        label={name}
        modelId={value}
        defaultLabel={autoLabel}
        onChange={model => onChange(model?.id ?? null)}
      />
    </SettingsRow>
  );
}
