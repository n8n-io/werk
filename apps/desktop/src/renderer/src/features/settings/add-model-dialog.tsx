import type {AddModelInput} from '@n8n-loop/protocol/host-api/inputs';
import type {AppSettings} from '@n8n-loop/protocol/host-api/types';
import {CircleAlertIcon} from 'lucide-react';
import {useState} from 'react';

import {Alert, AlertDescription} from '@/components/ui/alert';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {ipcErrorMessage} from '@/lib/ipc-error';

import {CustomTab} from './custom-model-tab';

export function AddModelDialog({
  settings,
  onClose,
  onAdd,
  defaultCredentialId,
}: {
  defaultCredentialId?: string;
  settings: AppSettings;
  onClose: () => void;
  onAdd: (inputs: AddModelInput[]) => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);

  const submit = async (inputs: AddModelInput[]) => {
    try {
      await onAdd(inputs);
      onClose();
    } catch (err) {
      setError(ipcErrorMessage(err));
    }
  };

  const alert = error && (
    <Alert variant="destructive">
      <CircleAlertIcon />
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  );

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="max-h-[min(720px,calc(100%-2rem))] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add a custom model</DialogTitle>
          <DialogDescription>
            Use a model ID that your provider does not list.
          </DialogDescription>
        </DialogHeader>
        <CustomTab
          credentials={settings.credentials}
          defaultCredentialId={defaultCredentialId}
          error={alert}
          onCancel={onClose}
          onSubmit={submit}
        />
      </DialogContent>
    </Dialog>
  );
}
