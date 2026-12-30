import type {VoiceRecordingsState} from '@n8n-werk/protocol/host-api/ipc';
import {useEffect, useState} from 'react';

import {SettingsRow} from '@/components/settings-group';
import {Button} from '@/components/ui/button';
import {Switch} from '@/components/ui/switch';
import {formatSyncBytes} from '@/lib/account';
import {local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';
import {setVoiceRecordings, useVoiceRecordings} from '@/lib/voice-recordings';

/** Turns the recording of voice requests on, and shows or deletes what is kept. */
export function VoiceRecordingsRow() {
  const on = useVoiceRecordings();
  const [kept, setKept] = useState<VoiceRecordingsState | null>(null);

  const run = (action: 'status' | 'show' | 'delete') =>
    local()
      ?.voiceRecordings({action})
      .then(setKept)
      .catch(err => notify(ipcErrorMessage(err), 'error'));

  useEffect(() => {
    void run('status');
  }, [on]);

  return (
    <SettingsRow
      title="Record voice requests"
      description={
        kept?.count
          ? `${kept.count === 1 ? '1 request' : `${kept.count} requests`} kept on this computer, ${formatSyncBytes(kept.bytes)}. Each goes after 30 days.`
          : 'Keeps the sound, what was heard and what was done on this computer for 30 days, to find out why a request went wrong.'
      }
    >
      <div className="flex items-center gap-2">
        {kept?.count ? (
          <>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void run('show')}
            >
              Show
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void run('delete')}
            >
              Delete all
            </Button>
          </>
        ) : null}
        <Switch
          checked={on}
          onCheckedChange={setVoiceRecordings}
          aria-label="Record voice requests"
        />
      </div>
    </SettingsRow>
  );
}
