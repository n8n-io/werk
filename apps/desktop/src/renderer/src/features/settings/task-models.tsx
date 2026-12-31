import type {AppSettings} from '@n8n-werk/protocol/host-api/types';

import {ModelAuthBadge} from '@/components/model-auth-badge';
import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from '@/components/settings-group';
import {SettingsSelect} from '@/components/settings-select';

import type {Save} from './agent-tab';
import {modelAuthBadge} from './credential-state';
import {ProviderAvatar} from './provider-avatar';

/** The select value for "pick automatically"; it can't be empty, since that isn't a model id. */
const AUTO = 'auto';

/** Which model the side jobs run on: quick background work, and subagents. */
export function TaskModels({
  settings,
  onSave,
}: {
  settings: AppSettings;
  onSave: Save;
}) {
  if (settings.models.length === 0) return null;

  return (
    <SettingsSection
      title="Default models"
      hint="Applies to every workspace from the next message."
    >
      <SettingsCard>
        <TaskModelRow
          name="Small model"
          detail="Quick background jobs, such as naming new threads and checking whether a thread's goal is met. Runs with as little reasoning as the model allows."
          autoLabel="Automatic"
          autoDetail="Claude Haiku for Anthropic threads, GPT nano for OpenAI, else the thread's model."
          value={settings.smallModelId}
          settings={settings}
          onChange={id => onSave({smallModelId: id})}
        />
        <TaskModelRow
          name="Subagent model"
          detail="What subagents the agent hands research to run on, at that model's effort."
          autoLabel="Same as thread"
          autoDetail="Subagents run on the model of the thread that started them."
          value={settings.subagentModelId}
          settings={settings}
          onChange={id => onSave({subagentModelId: id})}
        />
        <TaskModelRow
          name="Memory model"
          detail="Condenses long threads into observations in the background. It reads much of the thread at once, so a large context window helps."
          autoLabel="Same as small model"
          autoDetail="Uses the small model."
          value={settings.observerModelId}
          settings={settings}
          onChange={id => onSave({observerModelId: id})}
        />
        <TaskModelRow
          name="Decision model"
          detail='Powers the "Auto" approval mode by evaluating whether risky actions should ask first. Always runs at the lowest reasoning effort.'
          autoLabel="Same as small model"
          autoDetail="Uses the small model."
          value={settings.decisionModelId}
          settings={settings}
          onChange={id => onSave({decisionModelId: id})}
        />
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
  autoLabel: string;
  autoDetail: string;
  value: string | null;
  settings: AppSettings;
  onChange: (id: string | null) => Promise<void>;
}) {
  const chosen = settings.models.find(m => m.id === value);

  // One group per provider, so a long list reads like the model picker.
  const providers = [...new Set(settings.models.map(m => m.providerName))];

  return (
    <SettingsRow
      title={name}
      description={chosen ? detail : `${detail} ${autoDetail}`}
    >
      <SettingsSelect
        title={name}
        aria-label={name}
        label={chosen?.name ?? autoLabel}
        value={chosen?.id ?? AUTO}
        onValueChange={next => void onChange(next === AUTO ? null : next)}
        options={[{value: AUTO, label: autoLabel}]}
        groups={providers.map(provider => ({
          label: provider,
          options: settings.models
            .filter(m => m.providerName === provider)
            .map(m => {
              const authBadge = modelAuthBadge(m, settings.credentials);

              return {
                value: m.id,
                label: m.name,
                badge: authBadge ? (
                  <ModelAuthBadge badge={authBadge} />
                ) : undefined,
                icon: (
                  <ProviderAvatar
                    providerId={m.providerId}
                    name={m.providerName}
                    size={18}
                    // The select draws the tile.
                    className="border-0 bg-transparent"
                  />
                ),
              };
            }),
        }))}
      />
    </SettingsRow>
  );
}
