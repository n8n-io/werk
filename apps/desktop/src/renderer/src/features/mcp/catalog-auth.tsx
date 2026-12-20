import type {McpCatalogEntry} from '@n8n-werk/protocol';
import {ChevronRightIcon} from 'lucide-react';
import {useState} from 'react';

import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';

import {SecretFields} from './secret-fields';

/** A separate form so Enter in the URL field always starts OAuth, even when expanded. */
export function AdvancedToken({
  entry,
  saved,
  values,
  onChange,
  disabled,
  ready: commonReady,
  onConnect,
}: {
  entry: McpCatalogEntry;
  saved: string[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  disabled: boolean;
  ready: boolean;
  onConnect: (entry: McpCatalogEntry) => void;
}) {
  const [open, setOpen] = useState(false);
  const token = entry.tokenAuth;
  if (!token) return null;
  const asks = token.secrets.filter(
    s =>
      !saved.includes(s.name) &&
      !entry.secrets.some(common => common.name === s.name),
  );

  const ready =
    commonReady && !disabled && asks.every(s => values[s.name]?.trim());

  return (
    <div className="flex flex-col gap-2.5 border-t border-hairline-soft pt-2.5">
      <button
        type="button"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 self-start type-caption text-muted-ink hover:text-ink"
      >
        <ChevronRightIcon className={cn('size-3', open && 'rotate-90')} />
        Advanced: Use an MCP access token
      </button>
      {open && (
        <form
          className="flex flex-col gap-2.5"
          onSubmit={e => {
            e.preventDefault();
            if (ready) onConnect({...entry, ...token, auth: 'secret'});
          }}
        >
          <SecretFields
            asks={asks}
            values={values}
            onChange={onChange}
            disabled={disabled}
          />
          <Button
            type="submit"
            size="xs"
            variant="outline"
            className="self-start"
            disabled={!ready}
          >
            Connect with token
          </Button>
        </form>
      )}
    </div>
  );
}
