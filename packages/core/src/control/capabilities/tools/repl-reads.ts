import type {ScriptTelemetry} from '@n8n-werk/protocol';

export type ReplMetrics = Pick<
  ScriptTelemetry,
  'initMs' | 'coldStart' | 'stateRestored' | 'stateBytes' | 'deadlineExceeded'
>;

export interface Reads {
  read(path: string): Promise<string | null>;
  list(dir?: string): Promise<string[] | null>;
  search(
    pattern: string,
    dir: string,
    options: {literal: boolean},
  ): Promise<unknown[]>;
}

export async function lookup(
  fs: Reads,
  name: string,
  args: unknown[],
): Promise<string | unknown[] | null> {
  const [first, second = '.'] = args;
  if (name === 'ls' && args.length === 0) return fs.list();

  if (typeof first === 'string' && typeof second === 'string') {
    if (name === 'ls' && args.length === 1) return fs.list(first);
    if (name === 'read' && args.length === 1) return fs.read(first);
    if (name === 'grep' && args.length <= 2)
      return fs.search(first, second, {literal: true});
  }

  throw new Error(
    'Use read(path), ls(dir=".") or grep(text, dir=".") with positional strings.',
  );
}
