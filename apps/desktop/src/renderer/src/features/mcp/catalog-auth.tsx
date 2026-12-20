import type {McpCatalogEntry} from '@n8n-werk/protocol';

import {Button} from '@/components/ui/button';
import {Tabs, TabsContent, TabsList, TabsTrigger} from '@/components/ui/tabs';

import {SecretFields} from './secret-fields';
import type {SecretAsk} from './secrets';

export function CatalogAuth({
  entry,
  asks,
  saved,
  values,
  onChange,
  disabled,
  onConnect,
  onCancel,
  autoFocus,
}: {
  entry: McpCatalogEntry;
  asks: SecretAsk[];
  saved: string[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  disabled: boolean;
  onConnect: (entry: McpCatalogEntry) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
}) {
  const token = entry.tokenAuth;

  function form(selected: McpCatalogEntry, fields: SecretAsk[], label: string) {
    const ready = !disabled && fields.every(s => values[s.name]?.trim());

    return (
      <form
        className="flex flex-col gap-3.5"
        onSubmit={e => {
          e.preventDefault();
          if (ready) onConnect(selected);
        }}
      >
        <SecretFields
          asks={fields}
          values={values}
          onChange={onChange}
          disabled={disabled}
          autoFocus={autoFocus && !token}
        />
        <div className="flex items-center justify-end gap-2">
          {onCancel && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={onCancel}
            >
              Cancel
            </Button>
          )}
          <Button type="submit" size="xs" disabled={!ready}>
            {label}
          </Button>
        </div>
      </form>
    );
  }

  if (!token) return form(entry, asks, 'Save and connect');

  const extra = token.secrets.filter(
    s =>
      !saved.includes(s.name) &&
      !entry.secrets.some(common => common.name === s.name),
  );

  const animation =
    'motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1 duration-150';

  return (
    <Tabs defaultValue="oauth" className="gap-3">
      <TabsList
        aria-label="Authentication method"
        className="border border-hairline group-data-horizontal/tabs:h-[30px]"
      >
        <TabsTrigger value="oauth" disabled={disabled}>
          OAuth
        </TabsTrigger>
        <TabsTrigger value="token" disabled={disabled}>
          MCP token
        </TabsTrigger>
      </TabsList>
      <TabsContent value="oauth" className={animation}>
        {form(entry, asks, 'Sign in with OAuth')}
      </TabsContent>
      <TabsContent value="token" className={animation}>
        {form(
          {...entry, ...token, auth: 'secret'},
          [...asks, ...extra],
          'Connect with token',
        )}
      </TabsContent>
    </Tabs>
  );
}
