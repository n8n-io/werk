import type {ModelUpdate} from '@n8n-werk/protocol/host-api/inputs';
import type {
  CredentialSummary,
  ModelSummary,
} from '@n8n-werk/protocol/host-api/types';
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

/** Changes what was entered for a custom model: its name, ID, credential, context window, reasoning and price. */
export function EditModelDialog({
  model,
  credentials,
  onClose,
  onSave,
}: {
  model: ModelSummary;
  credentials: CredentialSummary[];
  onClose: () => void;
  onSave: (update: ModelUpdate) => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="max-h-[min(720px,calc(100%-2rem))] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Edit {model.name}</DialogTitle>
          <DialogDescription>
            Threads on this model use the changes from their next message.
          </DialogDescription>
        </DialogHeader>
        <CustomTab
          model={model}
          // A model keeps its API type, so only credentials that speak it can take over.
          credentials={credentials.filter(c => c.adapter === model.adapter)}
          error={
            error && (
              <Alert variant="destructive">
                <CircleAlertIcon />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )
          }
          onCancel={onClose}
          onSubmit={async ([input]) => {
            if (input?.kind !== 'custom') return;

            try {
              await onSave({
                name: input.name,
                modelId: input.modelId,
                credentialId: input.credentialId,
                contextWindow: input.contextWindow,
                maxOutput: input.maxOutput ?? 0,
                reasoning: input.reasoning,
                // Blank boxes clear a price that was set.
                price: input.price ?? null,
                ...(input.capabilities !== undefined
                  ? {capabilities: input.capabilities}
                  : {}),
              });

              onClose();
            } catch (err) {
              setError(ipcErrorMessage(err));
            }
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
