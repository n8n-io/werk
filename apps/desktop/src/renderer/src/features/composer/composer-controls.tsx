import type {AppSettings, SessionInfo} from '@n8n-loop/protocol/host-api/types';

import {ApprovalsPicker, NetworkPicker} from '@/components/access-pickers';
import {
  ModelEffortPicker,
  PickerOption,
  PickerSection,
} from '@/components/model-effort-picker';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {contextLimitOptions, formatTokens} from '@/lib/model-format';
import {notify} from '@/lib/notify';

type ModelInfo = AppSettings['models'][number];

/** The model, reasoning effort, approval policy and network pickers in the composer's footer. */
export function ComposerControls({
  settings,
  session,
  onSettings,
  onAddModel,
}: {
  settings: AppSettings;
  session: SessionInfo;
  onSettings: (settings: AppSettings) => void;
  onAddModel: () => void;
}) {
  // In a thread the choice is that thread's alone; before the first message there's no thread yet, so it sets the
  // defaults the next thread starts with.
  const threadId = session.threadId;
  const models = settings.models.filter(m => m.keySource !== 'missing');
  const selected = models.find(m => m.id === session.modelId);

  const selectModel = async (model: ModelInfo, effort: string | null) => {
    if (threadId) {
      // The picker gives null for the model's own level; the thread keeps that level, not "whatever the model says".
      const level = effort ?? model.effort;
      onSettings(
        await host.settings({
          type: 'settings.selectModel',
          modelId: model.id,
          threadId,
          ...(level && {effort: level}),
        }),
      );

      return;
    }

    let next = await host.selectModel(model.id);
    if (effort && effort !== model.effort)
      next = await host.updateModel(model.id, {effort});
    onSettings(next);
  };

  // Older threads follow the app's until changed here, which gives them their own.
  const policy = (threadId && session.threadPolicy) || settings.policy;
  const network = (threadId && session.threadNetwork) || settings.network;

  const setContext = async (m: ModelInfo, value: string) => {
    const n = Number(value);
    // Kept as a number even at the model's setting, so a later change to the model in Settings doesn't reach it.
    const next = threadId
      ? await host.settings({
          type: 'settings.setThreadContext',
          threadId,
          contextLimit: n,
        })
      : await host.updateModel(m.id, {
          contextLimit: n >= m.contextWindow ? null : n,
        });

    onSettings(next);
  };

  const contextMenu = (m: ModelInfo) => {
    const current =
      (threadId ? session.threadContextLimit : null) ??
      m.contextLimit ??
      m.contextWindow;

    const sizes = contextLimitOptions(m.contextWindow, current);
    if (sizes.length < 2) return null;

    return (
      <>
        <PickerSection>Context window</PickerSection>
        {sizes.map(n => (
          <PickerOption
            key={n}
            label={formatTokens(n)}
            checked={n === current}
            onClick={() =>
              void setContext(m, String(n)).catch(err =>
                notify(ipcErrorMessage(err), 'error'),
              )
            }
          />
        ))}
      </>
    );
  };

  return (
    <>
      <ModelEffortPicker
        settings={settings}
        modelId={selected?.id ?? null}
        effort={threadId ? session.threadEffort : null}
        onChange={(model, effort) =>
          model ? selectModel(model, effort) : undefined
        }
        extra={contextMenu}
        onManage={onAddModel}
      />
      <ApprovalsPicker
        iconOnly
        value={policy}
        onChange={async value => {
          if (!value) return;
          onSettings(
            threadId
              ? await host.settings({
                  type: 'settings.setThreadAccess',
                  threadId,
                  policy: value,
                })
              : await host.updateSettings({policy: value}),
          );
        }}
      />
      <NetworkPicker
        iconOnly
        value={network}
        onChange={async value => {
          if (!value) return;
          onSettings(
            threadId
              ? await host.settings({
                  type: 'settings.setThreadAccess',
                  threadId,
                  network: value,
                })
              : await host.updateSettings({network: value}),
          );
        }}
      />
    </>
  );
}
