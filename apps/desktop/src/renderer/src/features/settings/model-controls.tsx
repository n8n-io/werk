import type {
  CredentialSummary,
  ModelSummary,
} from '@n8n-werk/protocol/host-api/types';

import {EffortIcon, KeyIcon, XIcon} from '@/components/icons';
import {SettingsSelect} from '@/components/settings-select';
import {Button} from '@/components/ui/button';
import {
  capitalize,
  contextLimitOptions,
  effortBars,
  formatContextOption,
  formatTokens,
} from '@/lib/model-format';

import {isSubscriptionCredential} from './credential-state';
import type {ModelActions} from './models-tab';

const NO_CREDENTIAL = '__none__';

/** The per-model pickers: reasoning effort, context window, and the credential when there's a choice. */
export function ModelControls({
  model,
  removable,
  credentials,
  showCredential,
  actions,
  run,
}: {
  model: ModelSummary;
  removable?: boolean;
  credentials: CredentialSummary[];
  showCredential: boolean;
  actions: ModelActions;
  run: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const contextSetting = model.contextLimit ?? model.contextWindow;
  const contextSizes = contextLimitOptions(model.contextWindow, contextSetting);
  const modelSubKind = model.id.startsWith('claude-subscription/')
    ? 'claude-subscription'
    : model.id.startsWith('claude-cli-config/')
      ? 'claude-cli-config'
      : model.id.startsWith('chatgpt-subscription/')
        ? 'chatgpt-subscription'
        : null;

  const usable = credentials.filter(c => {
    if (modelSubKind)
      return c.authKind === modelSubKind || c.id === model.credentialId;
    if (isSubscriptionCredential(c) || c.authKind === 'claude-cli-config')
      return c.id === model.credentialId;

    return (
      c.adapter === model.adapter ||
      c.id === model.credentialId ||
      (c.providerId === 'bifrost' &&
        (model.adapter === 'anthropic' ||
          model.adapter === 'openai' ||
          model.adapter === 'openai-compatible'))
    );
  });

  const credentialName = credentials.find(
    c => c.id === model.credentialId,
  )?.name;

  const none =
    model.keySource === 'env' ? 'Environment variable' : 'No credential';

  return (
    <>
      {showCredential && (
        <SettingsSelect
          small
          icon={<KeyIcon size={12} />}
          title="Credential"
          label={credentialName ?? none}
          value={model.credentialId ?? NO_CREDENTIAL}
          aria-label={`${model.name} credential`}
          onValueChange={value =>
            void run(() =>
              actions.update(model.id, {
                credentialId: value === NO_CREDENTIAL ? null : value,
              }),
            )
          }
          options={[
            {value: NO_CREDENTIAL, label: none},
            ...usable.map(c => ({value: c.id, label: c.name})),
          ]}
        />
      )}
      {model.reasoning && model.effort && (
        <SettingsSelect
          small
          icon={
            <EffortIcon
              bars={effortBars(model.reasoning, model.effort)}
              size={12}
            />
          }
          title="Reasoning effort"
          label={capitalize(model.effort)}
          value={model.effort}
          aria-label={`${model.name} reasoning effort`}
          onValueChange={value =>
            void run(() => actions.update(model.id, {effort: value}))
          }
          options={model.reasoning.levels.map(l => ({
            value: l,
            label: capitalize(l),
            icon: (
              <EffortIcon bars={effortBars(model.reasoning!, l)} size={12} />
            ),
          }))}
        />
      )}
      {contextSizes.length > 1 && (
        <SettingsSelect
          small
          title="Context window threads on this model use; each thread can lower it from the model picker"
          label={formatTokens(contextSetting)}
          value={String(contextSetting)}
          aria-label={`${model.name} context window`}
          onValueChange={value => {
            const n = Number(value);
            void run(() =>
              actions.update(model.id, {
                contextLimit: n >= model.contextWindow ? null : n,
              }),
            );
          }}
          options={contextSizes.map(n => ({
            value: String(n),
            label: `${formatContextOption(n, contextSizes)} context`,
          }))}
        />
      )}
      {removable && (
        <Button
          variant="ghost"
          size="icon-sm"
          title="Remove model"
          aria-label={`Remove ${model.name}`}
          onClick={() => {
            if (confirm(`Remove "${model.name}"?`))
              void run(() => actions.remove(model.id));
          }}
        >
          <XIcon size={13} />
        </Button>
      )}
    </>
  );
}
