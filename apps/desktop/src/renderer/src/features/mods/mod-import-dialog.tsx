import type {ModBundleInspectResult} from '@n8n-werk/protocol/host-api/mods';
import {AlertTriangleIcon, PackageIcon, ShieldCheckIcon} from 'lucide-react';
import {useState} from 'react';

import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {showNotice} from '@/lib/notify';

export function ModImportDialog({
  open,
  inspected,
  dataBase64,
  onClose,
  onInstalled,
}: {
  open: boolean;
  inspected: ModBundleInspectResult | null;
  dataBase64: string | null;
  onClose: () => void;
  onInstalled: (id: string) => void;
}) {
  const [overwrite, setOverwrite] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!inspected || !dataBase64) return null;

  const {manifest, warnings, alreadyInstalled, fileCount} = inspected;
  const perms = manifest.permissions ?? [];
  const slots = manifest.mcpSlots ?? [];

  async function handleInstall() {
    if (!dataBase64) return;
    setInstalling(true);
    setError(null);

    try {
      const res = await host.modsInstallBundle({
        dataBase64,
        overwrite: alreadyInstalled ? overwrite : false,
        enable: true,
      });

      showNotice({
        tone: 'done',
        title: `Installed ${manifest.name}`,
        ...(res.warnings.length ? {lines: res.warnings.slice(0, 3)} : {}),
      });

      onInstalled(res.id);
      onClose();
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setInstalling(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (!next && !installing) onClose();
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <PackageIcon className="size-4 text-primary" />
            <span>Install {manifest.name}</span>
          </DialogTitle>
          <DialogDescription>
            {manifest.description} ({fileCount}{' '}
            {fileCount === 1 ? 'file' : 'files'} · id:{' '}
            <code>{manifest.id}</code>)
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1 text-xs">
          {perms.length > 0 && (
            <div className="rounded-md border border-hairline bg-surface-soft/50 p-3">
              <div className="mb-1.5 flex items-center gap-1.5 font-medium text-ink">
                <ShieldCheckIcon className="size-3.5 text-muted" />
                <span>Permissions requested ({perms.length})</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {perms.map(p => (
                  <span
                    key={p}
                    className="rounded-full border border-hairline bg-surface px-2 py-0.5 font-mono text-[11px] text-ink/85"
                  >
                    {p}
                  </span>
                ))}
              </div>
            </div>
          )}

          {slots.length > 0 && (
            <div className="rounded-md border border-hairline bg-surface-soft/50 p-3">
              <div className="mb-1 font-medium text-ink">
                MCP integrations ({slots.length})
              </div>
              <ul className="space-y-1 text-muted">
                {slots.map(s => (
                  <li key={s.id}>
                    <span className="font-medium text-ink">{s.label}</span>
                    {s.write
                      ? ' (read + approval-gated write)'
                      : ' (read-only)'}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {warnings.length > 0 && (
            <div className="rounded-md border border-warning-ink/30 bg-warning-soft p-3 text-ink">
              <div className="mb-1 flex items-center gap-1.5 font-medium text-warning-ink">
                <AlertTriangleIcon className="size-3.5" />
                <span>Portability notes</span>
              </div>
              <ul className="list-disc space-y-1 pl-4 text-[11px] text-ink/85">
                {warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}

          {alreadyInstalled && (
            <label className="flex cursor-pointer items-center gap-2 rounded-md border border-hairline bg-surface p-2.5 text-ink">
              <input
                type="checkbox"
                checked={overwrite}
                onChange={e => setOverwrite(e.target.checked)}
              />
              <span>
                A mod with id <code>{manifest.id}</code> is already installed.
                Replace it with this bundle.
              </span>
            </label>
          )}

          {error && (
            <div className="rounded-md border border-error-ink/30 bg-error-soft p-2.5 text-error-ink">
              {error}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={installing}>
            Cancel
          </Button>
          <Button
            onClick={() => void handleInstall()}
            disabled={installing || (alreadyInstalled && !overwrite)}
          >
            {installing ? 'Installing…' : 'Install & enable'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
