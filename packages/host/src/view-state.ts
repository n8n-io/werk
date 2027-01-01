import {
  type ViewStateEntries,
  withViewStateEntries,
} from '@n8n-werk/protocol/host-api/view-state';

import {JsonDoc} from './data/json-doc';
import type {DocumentStore} from './data/storage';

/** Where view state is kept among the account's documents. */
export const VIEW_STATE_DOC = 'view-state.json';

/** A value bigger than this is refused: view state is a few drafts and ids, not files. */
export const MAX_VIEW_VALUE = 1_000_000;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * What the app was left showing that's worth keeping (drafts, each place's last view, each project's place and side),
 * kept by the host so every window and device of the account sees the same, and it moves with the rest of the data.
 * Pure looks (theme, sidebar width) stay in the window.
 */
export class ViewState {
  private readonly doc: JsonDoc<Record<string, unknown>>;
  private values: Record<string, unknown> = {};
  private loading: Promise<void> | undefined;
  private pendingWrite: Promise<void> = Promise.resolve();

  constructor(
    documents: DocumentStore,
    private readonly onChange: (key: string, value: unknown) => void,
  ) {
    this.doc = new JsonDoc(documents, VIEW_STATE_DOC, () => ({}), {
      parse: raw => (isRecord(raw) ? raw : {}),
    });
  }

  /** Reads the document once, however many calls come in meanwhile: a second read would undo what the first set. */
  load(): Promise<void> {
    this.loading ??= this.doc
      .read()
      .then(values => {
        this.values = values;
      })
      .catch((err: unknown) => {
        this.loading = undefined;
        throw err;
      });

    return this.loading;
  }

  async all(): Promise<Record<string, unknown>> {
    await this.load();

    return {...this.values};
  }

  async set(key: string, value: unknown): Promise<void> {
    await this.load();
    await this.keep(key, value);
  }

  /** Changes single entries of the map kept under `key` (null forgets one), leaving the others as they are. */
  async update(key: string, changes: ViewStateEntries): Promise<void> {
    await this.load();
    await this.keep(key, withViewStateEntries(this.values[key], changes));
  }

  /** Takes the value in before its first wait, so changes made at the same time build on each other. */
  private async keep(key: string, value: unknown): Promise<void> {
    const text =
      value === null || value === undefined ? undefined : JSON.stringify(value);

    if (text !== undefined && text.length > MAX_VIEW_VALUE)
      throw new Error(`View state "${key}" is too big to keep.`);

    const values = {...this.values};
    const before = values[key];
    if (text === undefined) delete values[key];
    else values[key] = JSON.parse(text) as unknown;
    if (JSON.stringify(before) === text) return;

    this.values = values;
    const next = this.pendingWrite.then(() => this.doc.write(values));
    this.pendingWrite = next.catch(err => {
      console.error('ViewState write failed:', err);
    });

    await next;
    this.onChange(key, text === undefined ? null : values[key]);
  }
}
