import type {
  Workspace,
  SecretFileChoice,
} from '@n8n-werk/protocol/host-api/types';
import {
  CloudIcon,
  KeyRoundIcon,
  PackageIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import {useEffect, useState} from 'react';

import {CheckIcon, SettingsIcon, SpinnerIcon} from '@/components/icons';
import {
  ItemDetail,
  ItemIcon,
  ItemMain,
  ItemName,
  ItemRow,
  ItemText,
} from '@/components/item-row';
import {
  Page,
  PageActions,
  PageBody,
  PageDescription,
  PageHeader,
  PageTitle,
} from '@/components/page';
import {
  SettingsCard,
  SettingsGroup,
  SettingsGroupHead,
  SettingsGroupTitle,
} from '@/components/settings-group';
import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {host, local} from '@/lib/host';

const STEPS = [
  {
    title: 'Start a machine and clone the repository',
    detail: 'One Linux machine for this workspace, kept between threads.',
    icon: CloudIcon,
  },
  {
    title: 'Install and check',
    detail:
      'A thread reads the README, installs what it needs, runs the build and tests.',
    icon: PackageIcon,
  },
  {
    title: 'Copy your secret files',
    detail:
      "The files you pick below are read from this computer each time the machine starts. They're never committed.",
    icon: KeyRoundIcon,
  },
];

/**
 * A new thread in a Cloud that isn't set up yet: what setting it up does, which local files carry its secrets, and
 * the button that starts the setup thread.
 */
export function CloudSetup({
  project,
  connected,
  onOpenSettings,
}: {
  project: Workspace;
  /** A cloud provider is connected in Settings → Cloud. */
  connected: boolean;
  onOpenSettings: () => void;
}) {
  const isLocal = Boolean(local());
  const secrets = useSecretFiles(project.id, null, isLocal);
  const {picked} = secrets;
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const steps = isLocal ? STEPS : STEPS.slice(0, 2);

  const start = async () => {
    setStarting(true);
    setError(null);

    try {
      await host.setupCloud(project.id, [...picked]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStarting(false);
    }
  };

  return (
    <Page>
      <PageBody>
        <PageHeader>
          <CloudIcon size={40} className="mb-2 text-muted-ink" />
          <PageTitle>Cloud isn't set up for {project.name}</PageTitle>
          <PageDescription>
            Set it up once and every Cloud thread starts from a ready machine,
            with the same branches, worktrees and tools as Local.
          </PageDescription>
        </PageHeader>

        <SettingsGroup>
          <SettingsGroupHead>
            <SettingsGroupTitle>What happens</SettingsGroupTitle>
          </SettingsGroupHead>
          <SettingsCard>
            {steps.map(({title, detail, icon: Icon}) => (
              <ItemRow key={title}>
                <ItemMain>
                  <ItemIcon>
                    <Icon size={16} />
                  </ItemIcon>
                  <ItemText>
                    <ItemName>{title}</ItemName>
                    <ItemDetail className="whitespace-normal">
                      {detail}
                    </ItemDetail>
                  </ItemText>
                </ItemMain>
              </ItemRow>
            ))}
          </SettingsCard>
        </SettingsGroup>

        {isLocal && (
          <SettingsGroup>
            <SettingsGroupHead>
              <SettingsGroupTitle>Secret files</SettingsGroupTitle>
            </SettingsGroupHead>
            <SecretFileRows {...secrets} />
          </SettingsGroup>
        )}

        {error && <p className="type-small text-danger">{error}</p>}

        <PageActions>
          {connected ? (
            <Button disabled={starting} onClick={() => void start()}>
              {starting ? <SpinnerIcon size={13} /> : <CheckIcon size={13} />}
              Set up cloud
            </Button>
          ) : (
            <Button onClick={onOpenSettings}>
              <SettingsIcon size={13} />
              Open Cloud settings
            </Button>
          )}
        </PageActions>
      </PageBody>
    </Page>
  );
}

/**
 * The secret files found in the project's folder, and which are picked. `chosen` is the saved choice; null picks the
 * likely ones: git-ignored files aren't in the clone, so the machine needs them, and live keys are left to the user.
 */
function useSecretFiles(
  workspaceId: string,
  chosen: string[] | null,
  enabled = true,
) {
  const [files, setFiles] = useState<SecretFileChoice[] | null>(
    enabled ? null : [],
  );

  const [picked, setPicked] = useState<Set<string>>(new Set(chosen ?? []));

  useEffect(() => {
    if (!enabled) return;
    let live = true;

    host
      .cloudSecretCandidates(workspaceId)
      .then(found => {
        if (!live) return;
        // Saved files that are gone from the folder still show, so they can be unpicked.
        const missing = (chosen ?? [])
          .filter(p => !found.some(f => f.path === p))
          .map(path => ({path, count: 0, live: false, ignored: true}));

        setFiles([...found, ...missing]);
        if (!chosen)
          setPicked(
            new Set(found.filter(f => f.ignored && !f.live).map(f => f.path)),
          );
      })
      .catch(() => live && setFiles([]));

    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  const toggle = (path: string, on: boolean) =>
    setPicked(prev => {
      const next = new Set(prev);
      if (on) next.add(path);
      else next.delete(path);

      return next;
    });

  return {files, picked, toggle};
}

function SecretFileRows({
  files,
  picked,
  toggle,
}: ReturnType<typeof useSecretFiles>) {
  return (
    <SettingsCard>
      {files === null ? (
        <ItemRow>
          <ItemMain className="type-small text-muted-ink">
            <SpinnerIcon size={13} /> Looking for files that set secrets…
          </ItemMain>
        </ItemRow>
      ) : files.length === 0 ? (
        <ItemRow>
          <ItemMain className="type-small text-muted-ink">
            No .env or secrets files found. You can add some later in Settings →
            Cloud.
          </ItemMain>
        </ItemRow>
      ) : (
        files.map(f => (
          <ItemRow key={f.path}>
            <ItemMain>
              <ItemText>
                <ItemName className="font-mono font-normal">{f.path}</ItemName>
                <ItemDetail className="flex items-center gap-1">
                  {f.live && (
                    <TriangleAlertIcon size={11} className="text-danger" />
                  )}
                  {[
                    `${f.count} value${f.count === 1 ? '' : 's'}`,
                    f.ignored ? 'not in git' : 'in git already',
                    f.live && 'looks like a live production key',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </ItemDetail>
              </ItemText>
              <Switch
                checked={picked.has(f.path)}
                onCheckedChange={on => toggle(f.path, on)}
                aria-label={`Copy ${f.path}`}
              />
            </ItemMain>
          </ItemRow>
        ))
      )}
    </SettingsCard>
  );
}

/** Asks which port of the cloud machine to open, then opens its forwarded URL in the browser. */
export function CloudPreviewDialog({
  project,
  onClose,
}: {
  project: Workspace;
  onClose: () => void;
}) {
  const [port, setPort] = useState('3000');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const n = Number(port);
  const valid = Number.isInteger(n) && n >= 1 && n <= 65535;

  const open = async () => {
    if (!valid) return;
    setBusy(true);
    setError(null);

    try {
      window.open(await host.cloudPreviewUrl(project.id, n), '_blank');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={o => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Open preview</DialogTitle>
          <DialogDescription>
            A server running on {project.name}'s cloud machine, opened in your
            browser.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={e => {
            e.preventDefault();
            void open();
          }}
        >
          <Input
            autoFocus
            inputMode="numeric"
            aria-label="Port"
            value={port}
            onChange={e => setPort(e.target.value.trim())}
          />
        </form>
        {error && <p className="type-small text-danger">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={!valid || busy}
            onClick={() => void open()}
          >
            Open
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Changes which local files a set-up Cloud copies to its machine; they're read again on its next start. */
export function CloudSecretsDialog({
  project,
  onClose,
}: {
  project: Workspace;
  onClose: () => void;
}) {
  const secrets = useSecretFiles(project.id, project.cloud?.secretFiles ?? []);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    try {
      await host.setCloudSecretFiles(project.id, [...secrets.picked]);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Secret files</DialogTitle>
          <DialogDescription>
            Copied from this computer to {project.name}'s cloud machine each
            time it starts. Never committed or kept in the machine's snapshot.
          </DialogDescription>
        </DialogHeader>
        <div className="max-h-[50vh] overflow-y-auto">
          <SecretFileRows {...secrets} />
        </div>
        {error && <p className="type-small text-danger">{error}</p>}
        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => void save()}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
