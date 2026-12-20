import {n8nMcpSettingsUrl} from '@n8n-werk/protocol';

import {KeyIcon} from '@/components/icons';
import {Input} from '@/components/ui/input';
import {cn} from '@/lib/utils';

import type {SecretAsk} from './secrets';

/** Password fields for the secrets a server needs; the values go straight to the host's encrypted store. */
export function SecretFields({
  asks,
  values,
  onChange,
  disabled,
  saved = [],
  instanceUrl,
}: {
  asks: SecretAsk[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  disabled?: boolean;
  /** Secrets already stored: their fields replace the value, and may stay empty to keep it. */
  saved?: string[];
  instanceUrl?: string;
}) {
  if (asks.length === 0) return null;
  const n8nSettings = n8nMcpSettingsUrl(
    values.N8N_INSTANCE_URL?.trim() || instanceUrl || '',
  );

  const passwords = asks.filter(s => s.kind !== 'url').length;

  return (
    <div className="flex flex-col gap-2.5">
      {asks.map(s => (
        <div
          key={s.name}
          className="flex items-center gap-3 max-md:flex-col max-md:items-stretch max-md:gap-2"
        >
          <div className="flex min-w-0 flex-1 items-start gap-1.5">
            {s.kind !== 'url' && (
              <KeyIcon size={13} className="mt-0.75 shrink-0 text-muted-ink" />
            )}
            <span className="flex min-w-0 flex-col gap-px">
              <label
                htmlFor={`secret-${s.name}`}
                className={cn(
                  'truncate type-small text-ink',
                  !s.label && 'font-mono',
                )}
              >
                {s.label ?? s.name}
              </label>
              {s.kind !== 'url' && (s.label || s.help) && (
                <span className="flex min-w-0 items-center gap-1.5 type-caption text-muted-ink [--text-caption-size:11px]">
                  {s.label && (
                    <span className="truncate font-mono">{s.name}</span>
                  )}
                  {s.label && s.help && <span aria-hidden>·</span>}
                  {s.help && (
                    <a
                      href={
                        s.name === 'N8N_MCP_TOKEN'
                          ? (n8nSettings ?? s.help)
                          : s.help
                      }
                      target="_blank"
                      rel="noreferrer"
                      className="shrink-0 underline decoration-dotted underline-offset-2 hover:text-ink"
                    >
                      Where do I get this?
                    </a>
                  )}
                </span>
              )}
            </span>
          </div>
          <Input
            id={`secret-${s.name}`}
            type={s.kind === 'url' ? 'text' : 'password'}
            inputMode={s.kind === 'url' ? 'url' : undefined}
            className={
              s.kind === 'url'
                ? 'w-80 max-w-full max-md:w-full'
                : 'w-64 max-md:w-full'
            }
            value={values[s.name] ?? ''}
            onChange={e => onChange({...values, [s.name]: e.target.value})}
            placeholder={
              saved.includes(s.name)
                ? 'Paste a new value'
                : (s.placeholder ?? 'Paste the value')
            }
            autoComplete="off"
            disabled={disabled}
          />
        </div>
      ))}
      {passwords > 0 && (
        <p className="type-caption text-muted-ink">
          {passwords === 1 ? 'It stays' : 'They stay'} on this computer,
          encrypted; the agent never sees {passwords === 1 ? 'it' : 'them'}.
        </p>
      )}
    </div>
  );
}
