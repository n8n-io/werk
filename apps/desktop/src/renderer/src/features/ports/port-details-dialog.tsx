import type {ListeningPort} from '@n8n-werk/protocol/host-api/ports';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

export function PortDetailsDialog({
  port,
  onClose,
}: {
  port: ListeningPort | null;
  onClose: () => void;
}) {
  return (
    <Dialog open={port !== null} onOpenChange={open => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Port :{port?.port}</DialogTitle>
          <DialogDescription>
            {port?.processName ?? 'Unknown process'}
          </DialogDescription>
        </DialogHeader>
        {port && (
          <dl className="grid grid-cols-[72px_1fr] gap-x-3 gap-y-2 type-small">
            <dt className="text-muted-ink">Port</dt>
            <dd className="text-ink">{port.port}</dd>
            <dt className="text-muted-ink">Bind address</dt>
            <dd className="text-ink">{port.bindAddress ?? 'Unknown'}</dd>
            <dt className="text-muted-ink">Protocol</dt>
            <dd className="text-ink">{port.protocol}</dd>
            <dt className="text-muted-ink">PID</dt>
            <dd className="text-ink">{port.pid ?? 'Unknown'}</dd>
            <dt className="text-muted-ink">Process</dt>
            <dd className="min-w-0 break-all text-ink">
              {port.processName ?? 'Unknown'}
            </dd>
            <dt className="text-muted-ink">Command</dt>
            <dd className="min-w-0 break-all text-ink">
              {port.command ?? 'Unknown'}
            </dd>
            <dt className="text-muted-ink">Owner</dt>
            <dd className="text-ink">
              {port.ownedByPlace ? 'This checkout' : 'Other'}
            </dd>
          </dl>
        )}
      </DialogContent>
    </Dialog>
  );
}
