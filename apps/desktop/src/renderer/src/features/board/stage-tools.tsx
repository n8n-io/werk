import type {StageTools} from '@n8n-werk/protocol/host-api/board';
import {BROWSER_APP} from '@n8n-werk/protocol/host-api/bots';
import {ChevronDownIcon} from 'lucide-react';

import {SettingsSelect} from '@/components/settings-select';
import {Button} from '@/components/ui/button';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {Switch} from '@/components/ui/switch';
import {useMcpView} from '@/features/mcp';

type Access = StageTools['apps'][string];

const ACCESS = [
  {value: 'off', label: 'Off', description: "Can't use it"},
  {
    value: 'read',
    label: 'Reads only',
    description: 'Looks things up, never changes anything',
  },
  {
    value: 'ask',
    label: 'Asks first',
    description: 'Asks you before every change, every time',
  },
  {
    value: 'auto',
    label: 'Does it all',
    description: 'Reads and changes without asking',
  },
];

const FILES = [
  {
    value: 'usual',
    label: 'As usual',
    description: 'Changes files and runs commands, as its thread may',
  },
  {
    value: 'read',
    label: 'Reads only',
    description: "Can't change files, or run commands that do more than read",
  },
];

/** A stage's own list of what its agent may use. Off, the agent has everything its thread has. */
export function StageToolsEditor({
  workspaceId,
  value,
  onChange,
}: {
  workspaceId: string;
  value: StageTools | undefined;
  onChange: (tools: StageTools | undefined) => void;
}) {
  const {view} = useMcpView({workspaceId});
  const servers = (view?.servers ?? []).filter(s => s.state !== 'disabled');
  // One that was picked and isn't connected now still counts, so it has to be there to take off.
  const gone = Object.keys(value?.apps ?? {}).filter(
    name => name !== BROWSER_APP && !servers.some(s => s.name === name),
  );

  const set = (app: string, access: Access | undefined) => {
    if (!value) return;
    const {[app]: _was, ...rest} = value.apps;
    onChange({...value, apps: access ? {...rest, [app]: access} : rest});
  };

  const row = (app: string, label: string, changes: string[]) => (
    <AppRow
      key={app}
      label={label}
      access={value?.apps[app]}
      changes={changes}
      onChange={access => set(app, access)}
    />
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span
            id="stage-tools-label"
            className="text-[11.5px] font-medium text-muted-ink"
          >
            Only the tools I pick
          </span>
          <p className="text-[11px] text-muted-soft">
            {value
              ? 'Everything else is refused here, also what you always allowed elsewhere.'
              : 'Off: the agent may use everything its thread has.'}
          </p>
        </div>
        <Switch
          aria-labelledby="stage-tools-label"
          checked={Boolean(value)}
          onCheckedChange={on => onChange(on ? {apps: {}} : undefined)}
        />
      </div>

      {value && (
        <div className="flex flex-col rounded-[10px] border border-hairline-soft bg-surface-card">
          <Row label="Files and commands">
            <SettingsSelect
              small
              aria-label="Files and commands"
              label={FILES[value.files ? 1 : 0]!.label}
              value={value.files ?? 'usual'}
              onValueChange={v => {
                const {files: _was, ...rest} = value;
                onChange(v === 'read' ? {...rest, files: 'read'} : rest);
              }}
              options={FILES}
            />
          </Row>
          {row(BROWSER_APP, 'Browser', [])}
          {servers.map(s =>
            row(
              s.name,
              s.name,
              s.tools.filter(t => !t.readOnly).map(t => t.name),
            ),
          )}
          {gone.map(name => row(name, `${name} (not connected)`, []))}
        </div>
      )}

      {value && !value.files && (
        <p className="text-[11px] text-muted-soft">
          Commands can still reach the internet. Pick “Reads only” for files and
          commands if nothing may leave this step.
        </p>
      )}
    </div>
  );
}

function Row({label, children}: {label: string; children: React.ReactNode}) {
  return (
    <div className="flex min-h-9 items-center gap-2 border-b border-hairline-soft px-2.5 py-1 last:border-b-0">
      <span className="min-w-0 flex-1 truncate text-[12.5px] text-ink">
        {label}
      </span>
      {children}
    </div>
  );
}

function AppRow({
  label,
  access,
  changes,
  onChange,
}: {
  label: string;
  access: Access | undefined;
  /** The app's tools that may change something, when it's connected. */
  changes: string[];
  onChange: (access: Access | undefined) => void;
}) {
  const value = access?.access ?? 'off';
  const {only} = access ?? {};
  // Ones picked earlier that the app no longer has stay listed: they'd count again if it got them back.
  const all = [...new Set([...changes, ...(only ?? [])])];
  const allowed = only
    ? `${only.length} of ${all.length} changes`
    : 'Any change';

  return (
    <Row label={label}>
      {access && value !== 'read' && all.length > 0 && (
        <Popover>
          <PopoverTrigger
            render={
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label={`${allowed} in ${label}`}
                className="h-6 gap-1 px-1.5 text-[11.5px] text-muted-ink"
              />
            }
          >
            {allowed}
            <ChevronDownIcon size={11} />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-72 p-1.5">
            <Choice
              checked={!only}
              label="Any change"
              onChange={on => onChange({...access, only: on ? undefined : []})}
            />
            <div className="my-1 border-t border-hairline-soft" />
            <div className="max-h-64 overflow-y-auto">
              {all.map(tool => (
                <Choice
                  key={tool}
                  checked={!only || only.includes(tool)}
                  label={tool}
                  onChange={on =>
                    onChange({
                      ...access,
                      only: all.filter(t =>
                        t === tool ? on : !only || only.includes(t),
                      ),
                    })
                  }
                />
              ))}
            </div>
          </PopoverContent>
        </Popover>
      )}
      <SettingsSelect
        small
        aria-label={`What it may do in ${label}`}
        heading={`In ${label}, it…`}
        label={ACCESS.find(a => a.value === value)!.label}
        value={value}
        onValueChange={v =>
          onChange(
            v === 'off'
              ? undefined
              : {
                  access: v as Access['access'],
                  ...(v !== 'read' && only && {only}),
                },
          )
        }
        options={ACCESS}
      />
    </Row>
  );
}

function Choice({
  checked,
  label,
  onChange,
}: {
  checked: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded-[6px] px-2 py-1 text-[12px] text-ink hover:bg-floor-hover">
      <input
        type="checkbox"
        className="size-3.5 shrink-0"
        checked={checked}
        onChange={e => onChange(e.target.checked)}
      />
      <span className="min-w-0 truncate">{label}</span>
    </label>
  );
}
