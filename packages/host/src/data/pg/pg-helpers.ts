import type {Sql, SqlValue} from './sql';

/** Rows per multi-row VALUES insert statement; well under Postgres' 65,535 parameters. */
const CHUNK = 500;
/** Rows per bulk UNNEST insert statement (fixed 5–6 parameters regardless of row count). */
export const UNNEST_CHUNK = 5_000;

/** Formats a JS string array as a Postgres `text[]` literal. */
export function pgTextArray(values: readonly string[]): string {
  return `{${values.map(v => `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(',')}}`;
}

/** Formats a JS nullable integer array as a Postgres `int[]` literal. */
export function pgIntArray(values: readonly (number | null)[]): string {
  return `{${values.map(v => (v === null ? 'NULL' : String(v))).join(',')}}`;
}

/** Inserts `rows` (each `columns.length` values) in as few statements as it can. */
export async function insertRows(
  sql: Sql,
  table: string,
  columns: readonly string[],
  rows: readonly SqlValue[][],
  suffix = '',
): Promise<void> {
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const params: SqlValue[] = [];

    const values = chunk.map(row => {
      const marks = row.map(v => {
        params.push(v);

        return `$${params.length}`;
      });

      return `(${marks.join(', ')})`;
    });

    await sql.query(
      `insert into ${table} (${columns.join(', ')}) values ${values.join(', ')} ${suffix}`,
      params,
    );
  }
}

export const nextVersion = async (sql: Sql): Promise<number> => {
  const rows = await sql.query<{v: string}>(
    "select nextval('versions')::text as v",
  );

  return Number(rows[0]!.v);
};

function replaceNul(value: unknown, changed: {value: boolean}): unknown {
  if (typeof value === 'string') {
    if (!value.includes('\0')) return value;
    changed.value = true;

    return value.replaceAll('\0', '\uFFFD');
  }

  if (Array.isArray(value)) {
    return value.map(item => replaceNul(item, changed));
  }

  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};

    for (const [k, v] of Object.entries(value)) {
      const nextKey = k.includes('\0')
        ? ((changed.value = true), k.replaceAll('\0', '\uFFFD'))
        : k;

      out[nextKey] = replaceNul(v, changed);
    }

    return out;
  }

  return value;
}

/**
 * Replaces NUL (`\u0000`) escapes in a JSON string with U+FFFD without touching literal `\\u0000` text.
 * Postgres's `json` type accepts `\u0000` on insert, but `->>` and partial-index predicates over it fail with
 * `unsupported Unicode escape sequence`.
 */
export function scrubNulJson(json: string): string {
  if (!json.includes('\\u0000')) return json;

  const changed = {value: false};
  const scrubbed = replaceNul(JSON.parse(json) as unknown, changed);

  return changed.value ? JSON.stringify(scrubbed) : json;
}

/**
 * A row's body as JSON, with NUL in its strings (and keys) saved as U+FFFD. Tool output can have NUL
 * (e.g. `git ls-files -z`), and Postgres can't read any field out of a `json` value holding `\u0000`.
 */
export function bodyJson(value: unknown): string {
  return scrubNulJson(JSON.stringify(value));
}

/** Default tenant id used by local Postgres databases and single-tenant tests. */
export const LOCAL_ACCOUNT_ID = 'local';
