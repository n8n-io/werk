import type {AppSettings} from '@n8n-werk/protocol/host-api/types';

import {
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from '@/components/settings-group';
import {SettingsSelect} from '@/components/settings-select';
import {setMicId, useMicId, useMics} from '@/features/voice/use-mic';

import type {Save} from './agent-tab';

const AUTO = 'auto';

/**
 * Dictation's model and microphone, shown while the Dictation flag is on. The host lists the models the user's connections offer, best first; the microphone
 * is kept on this device and is also the one voice control records from.
 */
export function DictationSettingsSection({
  settings,
  onSave,
}: {
  settings: AppSettings;
  onSave: Save;
}) {
  const mic = useMicId();
  const mics = useMics();
  const models = settings.dictationModels ?? [];
  const saved = models.find(m => m.id === settings.dictationModelId);
  const active = saved ?? models[0];
  const value = saved ? saved.id : AUTO;

  const description = !active
    ? 'Connect OpenAI, Google, OpenRouter or a gateway to use the mic button in the composer.'
    : settings.dictationModelId && !saved
      ? `The model you picked is no longer connected, so dictation uses ${active.name}.`
      : active.live
        ? 'Your words are typed as you speak.'
        : 'Your words are typed when you stop talking.';

  const option = (m: (typeof models)[number]) => ({value: m.id, label: m.name});
  const chosenMic = mics.find(m => m.deviceId === mic);

  return (
    <SettingsSection
      title="Dictation"
      hint="Talk into the composer's mic button to type. Uses the models you already connected."
    >
      <SettingsCard>
        <SettingsRow title="Dictation model" description={description}>
          <SettingsSelect
            title="Dictation model"
            aria-label="Dictation model"
            label={
              saved
                ? saved.name
                : `Automatic${active ? ` (${active.name})` : ''}`
            }
            value={value}
            onValueChange={next =>
              void onSave({dictationModelId: next === AUTO ? null : next})
            }
            options={[
              {
                value: AUTO,
                label: 'Automatic',
                description:
                  'Live when a connection allows it, else the cheapest model that can hear audio.',
              },
            ]}
            groups={[
              {
                label: 'Live: typed as you speak',
                options: models.filter(m => m.live).map(option),
              },
              {
                label: 'Typed when you stop',
                options: models.filter(m => !m.live).map(option),
              },
            ].filter(g => g.options.length)}
          />
        </SettingsRow>
        <SettingsRow
          title="Microphone"
          description={
            mic && !chosenMic
              ? 'The microphone you picked is not connected, so the system default is used.'
              : 'Pick another input if the waveform stays flat while you talk.'
          }
        >
          <SettingsSelect
            title="Microphone"
            aria-label="Microphone"
            label={
              chosenMic ? chosenMic.label || 'Microphone' : 'System default'
            }
            value={chosenMic?.deviceId ?? AUTO}
            onValueChange={next => setMicId(next === AUTO ? null : next)}
            options={[
              {value: AUTO, label: 'System default'},
              ...mics.map(m => ({
                value: m.deviceId,
                label: m.label || 'Microphone',
              })),
            ]}
          />
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
