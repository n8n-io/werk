import type {AppSettings, SessionInfo} from '@n8n-loop/protocol/host-api/types';

import {ApprovalsPicker, NetworkPicker} from '@/components/access-pickers';
import {
  ModelEffortPicker,
  PickerOption,
  PickerSection,
} from '@/components/model-effort-picker';
import {Button} from '@/components/ui/button';
import {host} from '@/lib/host';
import {contextLimitOptions, formatTokens} from '@/lib/model-format';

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
            onClick={() => void setContext(m, String(n))}
          />
        ))}
      </>
    );
  };

  return (
    <>
      {settings.models.length > 0 && (
        <ModelEffortPicker
          models={models}
          defaultModelId={null}
          modelId={selected?.id ?? null}
          effort={threadId ? session.threadEffort : null}
          onChange={({modelId, effort}) => {
            const m = models.find(x => x.id === modelId);
            if (m) void selectModel(m, effort);
          }}
          extra={contextMenu}
          mobileExtra={m => {
            const current =
              (threadId ? session.threadContextLimit : null) ??
              m.contextLimit ??
              m.contextWindow;

            const sizes = contextLimitOptions(m.contextWindow, current);
            if (sizes.length < 2) return null;

            return (
              <div className="flex flex-col gap-1.5">
                <span className="type-caption font-medium text-muted-ink">
                  Context window
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {sizes.map(n => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => void setContext(m, String(n))}
                      className={
                        n === current
                          ? 'rounded-md border border-ink bg-ink px-2.5 py-1 type-caption font-medium text-surface'
                          : 'rounded-md border border-hairline bg-surface px-2.5 py-1 type-caption font-medium text-ink hover:bg-floor-hover'
                      }
                    >
                      {formatTokens(n)}
                    </button>
                  ))}
                </div>
              </div>
            );
          }}
          footer={close => (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-2 type-caption font-normal text-muted-ink"
              onClick={() => {
                close();
                onAddModel();
              }}
            >
              Add model…
            </Button>
          )}
          mobileFooter={close => (
            <button
              type="button"
              onClick={() => {
                close();
                onAddModel();
              }}
              className="flex w-full items-center rounded-lg px-3 py-2.5 text-left type-small text-muted-ink hover:bg-floor-hover hover:text-ink"
            >
              Add model…
            </button>
          )}
        />
      )}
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
