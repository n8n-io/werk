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
}: {
  asks: SecretAsk[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  disabled?: boolean;
  /** Secrets already stored: their fields replace the value, and may stay empty to keep it. */
  saved?: string[];
}) {
  if (asks.length === 0) return null;
  const passwords = asks.filter(s => s.kind !== 'url').length;

  return (
    <div className="@container/fields flex min-w-0 flex-col gap-2.5">
      {asks.map(s => (
        <div
          key={s.name}
          className="flex flex-col gap-2 @2xl/fields:flex-row @2xl/fields:items-center @2xl/fields:gap-3"
        >
          <div className="flex min-w-0 items-start gap-1.5 @2xl/fields:flex-1">
            {s.kind !== 'url' && (
              <KeyIcon size={13} className="mt-0.75 shrink-0 text-muted-ink" />
            )}
            <span className="flex min-w-0 flex-col gap-px">
              <label
                htmlFor={`secret-${s.name}`}
                className={cn(
                  'type-small whitespace-normal text-ink [overflow-wrap:anywhere]',
                  !s.label && 'font-mono',
                )}
              >
                {s.label ?? s.name}
              </label>
              {s.kind !== 'url' && (s.label || s.help) && (
                <span className="min-w-0 type-caption whitespace-normal text-muted-ink [overflow-wrap:anywhere] [--text-caption-size:11px]">
                  {s.label && <span className="font-mono">{s.name}</span>}
                  {s.label && s.help && <span aria-hidden> · </span>}
                  {s.help && (
                    <a
                      href={s.help}
                      target="_blank"
                      rel="noreferrer"
                      className="underline decoration-dotted underline-offset-2 hover:text-ink"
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
              s.kind === 'url' ? '@2xl/fields:w-80' : '@2xl/fields:w-64'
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
