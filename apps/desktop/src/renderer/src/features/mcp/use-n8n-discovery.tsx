import {useEffect, useRef, useState} from 'react';

import {Button} from '@/components/ui/button';
import {host} from '@/lib/host';

/** Pause setup before writing any settings or sending credentials to a different host. */
export function useN8nDiscovery() {
  const [detected, setDetected] = useState<string>();
  const pending = useRef<((url?: string) => void) | undefined>(undefined);
  useEffect(
    () => () => {
      pending.current?.();
      pending.current = undefined;
    },
    [],
  );

  function resolve(input: string): Promise<string | undefined> {
    return new Promise((done, reject) => {
      pending.current = done;
      void host
        .mcpCatalog({discoverN8n: input})
        .then(({detectedN8nUrl}) => {
          if (pending.current !== done) return;

          if (!detectedN8nUrl) {
            pending.current = undefined;
            done(input);

            return;
          }

          setDetected(detectedN8nUrl);
        })
        .catch(reject);
    });
  }

  function finish(value?: string) {
    pending.current?.(value);
    pending.current = undefined;
    setDetected(undefined);
  }

  const prompt = detected && (
    <div
      role="group"
      aria-label="Confirm detected n8n URL"
      className="flex flex-col gap-2 rounded-lg border border-hairline p-3 type-small"
    >
      <p>
        Your local n8n instance advertises a different URL. Only continue if you
        trust this address for sign-in and MCP requests.
      </p>
      <code className="break-all" dir="ltr">
        {detected}
      </code>
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => finish()}
        >
          Cancel
        </Button>
        <Button type="button" size="xs" onClick={() => finish(detected)}>
          Use detected URL
        </Button>
      </div>
    </div>
  );

  async function setupValues(
    entry: {id: string; auth: string} | undefined,
    values: Record<string, string>,
  ) {
    if (
      entry?.id !== 'n8n' ||
      entry.auth !== 'oauth' ||
      !values.N8N_INSTANCE_URL
    )
      return values;
    const url = await resolve(values.N8N_INSTANCE_URL);

    return url ? {...values, N8N_INSTANCE_URL: url} : undefined;
  }

  return {resolve, setupValues, prompt};
}
