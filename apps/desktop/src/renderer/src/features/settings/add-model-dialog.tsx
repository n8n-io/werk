import type {AddModelInput} from '@n8n-werk/protocol/host-api/inputs';
import type {AppSettings} from '@n8n-werk/protocol/host-api/types';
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
import {Tabs, TabsContent, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {ipcErrorMessage} from '@/lib/ipc-error';

import {CustomTab} from './custom-model-tab';
import {PredefinedTab} from './predefined-models-tab';

type Mode = 'predefined' | 'custom';

/** Adds models from the catalog or describes a custom one. */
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
  const [mode, setMode] = useState<Mode>('custom');
  // A custom endpoint has no catalog of its own.
  const customEndpoint = settings.credentials.some(
    c => c.id === defaultCredentialId && c.providerId === 'custom',
  );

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
          <DialogTitle>Add a model</DialogTitle>
          <DialogDescription>
            {customEndpoint
              ? "Pick from a provider's catalog, or connect any model by hand."
              : 'Enter a model ID that your provider does not list.'}
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={mode}
          onValueChange={value => {
            setMode(value as Mode);
            setError(null);
          }}
        >
          {customEndpoint && (
            <TabsList className="w-full">
              <TabsTrigger value="predefined">Predefined</TabsTrigger>
              <TabsTrigger value="custom">Custom</TabsTrigger>
            </TabsList>
          )}
          <TabsContent value="predefined" className="pt-3">
            <PredefinedTab
              enabled={
                new Set(
                  settings.models
                    .filter(
                      m =>
                        m.source === 'catalog' &&
                        m.credentialId === defaultCredentialId,
                    )
                    .map(m => `${m.providerId}/${m.modelId}`),
                )
              }
              credentials={settings.credentials.filter(
                c => c.id === defaultCredentialId,
              )}
              defaultCredentialId={defaultCredentialId}
              error={alert}
              onCancel={onClose}
              onSubmit={submit}
            />
          </TabsContent>
          <TabsContent value="custom" className="pt-3">
            <CustomTab
              credentials={settings.credentials}
              defaultCredentialId={defaultCredentialId}
              error={alert}
              onCancel={onClose}
              onSubmit={submit}
            />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
