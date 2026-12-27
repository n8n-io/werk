import type {McpService} from '@n8n-werk/mcp';
import type {
  TodoStatusOption,
  TodoStatusType,
} from '@n8n-werk/protocol/host-api/todos';

import {asRecord, asString, parseJsonLoose} from '../mcp-results';
import {
  type AdapterSyncResult,
  type RemoteTodoRecord,
  type TodoAdapter,
  extractArray,
  mcpConnectionState,
  pickTool,
} from './adapters';
import {NOTION_DEFAULT_STATUSES} from './capabilities';

const NOTION_TASK_DATABASE_QUERY = 'task';
const NOTION_MAX_DATABASES = 5;
const NOTION_MAX_SOURCES = 3;
const NOTION_ROW_LIMIT = 100;
const NOTION_MAX_ROW_PAGES = 5;
const NOTION_MAX_ITEMS = 50;

const NOTION_PEOPLE_TYPES = new Set(['person', 'people']);
const NOTION_ASSIGNEE_EXACT =
  /^(?:assignees?|assigned(?: to)?|owners?|responsible|dri)$/i;

const NOTION_ASSIGNEE_LIKE = /assign|owner|responsible|person|people/i;
const NOTION_NOT_ASSIGNEE = /\bby\b|\b(?:previous|former|contact)\b/i;

const NOTION_STATUS_NAME = /^(?:status|stage|state)$/i;
const NOTION_DONE_NAME =
  /^(?:done|completed?|finished|closed|resolved|status)$/i;

const NOTION_DUE_NAME = /due|deadline|target/i;
const NOTION_PRIORITY_NAME = /^priority$/i;
const NOTION_TITLE_NAMES = ['name', 'title', 'task', 'task name'];

const NOTION_DONE_WORDS = 'done|completed?|finished|closed|resolved|shipped';
const NOTION_NOT_DONE = new RegExp(
  `\\b(?:not|un|in)[\\s_-]*(?:yet[\\s_-]*)?(?:${NOTION_DONE_WORDS})`,
  'i',
);

const NOTION_DONE_LABEL = new RegExp(`\\b(?:${NOTION_DONE_WORDS})\\b`, 'i');
const NOTION_CANCELED =
  /\b(?:cancell?ed|abandoned|duplicate|wontfix)\b|\bwon[’']?t[\s_-]*(?:do|fix)\b/i;

const NOTION_CHECKBOX_STATUSES = NOTION_DEFAULT_STATUSES.filter(
  s => s.type !== 'started',
);

const NOTION_PERSON_REF = /user:\/\/|\bobject\W+user\b/i;
const NOTION_DATABASE_TYPE = /database|data_source|data-source/i;
const NOTION_DATA_SOURCE_TAG =
  /<data-source\s+url="(collection:\/\/[0-9a-z-]+)"/gi;

const NOTION_URL_SCOPE =
  /^(?:collection:\/\/|view:\/\/|https?:\/\/(?:[^/]+\.)?notion\.(?:so|site|com)\/)/i;

interface NotionProperty {
  type: string;
  readOnly?: boolean;
  options: TodoStatusOption[];
}

type NotionSchema = Map<string, NotionProperty>;

interface NotionDataSource {
  url: string;
  name?: string;
  schema: NotionSchema | null;
}

interface NotionSelf {
  id: string;
  name?: string;
}

function notionFailure(res: {
  needsAuth?: boolean;
  error?: string;
}): AdapterSyncResult {
  return {
    items: [],
    connectionState: res.needsAuth ? 'needs-auth' : 'error',
    error: res.error,
  };
}

function notionEmpty(error: string): AdapterSyncResult {
  return {items: [], connectionState: 'connected', error};
}

function notionWords(name: string): string {
  return name.trim().replace(/[\s_-]+/g, ' ');
}

function notionIdKey(id: string): string {
  return id.toLowerCase().replace(/-/g, '');
}

function notionPageId(r: Record<string, unknown>): string | undefined {
  const id = asString(r.id) ?? asString(r.page_id);
  if (id) return id;
  const path = asString(r.url)?.split(/[?#]/)[0];

  return path?.match(/[0-9a-f]{32}/gi)?.at(-1);
}

function isNotionUrlScope(scope: string): boolean {
  return NOTION_URL_SCOPE.test(scope.trim());
}

function isNotionViewUrl(scope: string): boolean {
  const trimmed = scope.trim();
  if (/^view:\/\//i.test(trimmed)) return true;

  try {
    const parsed = new URL(trimmed);

    return parsed.searchParams.has('v');
  } catch {
    return false;
  }
}

function stripViewParam(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete('v');

    return parsed.toString();
  } catch {
    return url;
  }
}

/** Resolve the connected Notion person (id and optional display name). */
async function notionSelf(
  mcp: McpService,
  server: string,
): Promise<{self: NotionSelf | null} | AdapterSyncResult> {
  const lookups: Array<[string | null, Record<string, unknown>]> = [
    [pickTool(mcp, server, ['notion-get-self']), {}],
    [pickTool(mcp, server, ['notion-get-users']), {user_id: 'self'}],
  ];

  let failure: AdapterSyncResult | null = null;

  for (const [tool, args] of lookups) {
    if (!tool) continue;
    const res = await mcp.callToolRaw(server, tool, args);
    if (res.needsAuth) return notionFailure(res);

    if (!res.ok) {
      failure ??= notionFailure(res);
      continue;
    }

    const parsed = asRecord(parseJsonLoose(res.text, res.structuredContent));
    const list = extractArray(parsed, ['results', 'users']);
    const listed = list.length === 1 ? asRecord(list[0]) : null;
    const user = asRecord(parsed?.user) ?? (list.length > 0 ? listed : parsed);

    const id = asString(user?.id);

    if (id && asString(user?.type) !== 'bot') {
      return {self: {id, name: asString(user?.name)}};
    }
  }

  return failure ?? {self: null};
}

function notionStatusType(raw: string, group = ''): TodoStatusType {
  const label = notionWords(raw);
  const groupWords = notionWords(group);

  if (NOTION_NOT_DONE.test(label)) return 'unstarted';
  // Cancel labels override the group, since Notion's Complete group often holds Canceled/Archived.
  if (NOTION_CANCELED.test(label)) return 'canceled';
  if (/complete|done/i.test(groupWords)) return 'completed';
  if (/progress/i.test(groupWords)) return 'started';

  if (/to ?do|not started/i.test(groupWords)) {
    return /backlog|triage/i.test(label) ? 'backlog' : 'unstarted';
  }

  if (NOTION_DONE_LABEL.test(label)) return 'completed';
  if (/backlog|triage/i.test(label)) return 'backlog';

  return /progress|review|^started$/i.test(label) ? 'started' : 'unstarted';
}

function notionStatusOption(label: string, group?: string): TodoStatusOption {
  const known = NOTION_DEFAULT_STATUSES.find(
    s => s.label.toLowerCase() === label.toLowerCase(),
  );

  return {
    id: known?.id ?? label.toLowerCase().replace(/\s+/g, '-'),
    label,
    type: notionStatusType(label, group),
  };
}

function deduplicateStatusOptions(
  raw: Array<{id?: string; label: string; group?: string}>,
): TodoStatusOption[] {
  const used = new Set<string>();

  return raw.map(({id, label, group}) => {
    const opt = notionStatusOption(label, group);
    const base = id ?? opt.id;
    let unique = base;
    for (let n = 2; used.has(unique); n++) unique = `${base}-${n}`;
    used.add(unique);

    return {...opt, id: unique};
  });
}

/**
 * Parse options for a status or select property from either:
 * - Official Notion MCP `<data-source-state>` (status uses `groups: {to_do, in_progress, complete}` object; select uses `options: []`)
 * - Notion REST API shape (`options: []` + `groups: [{name, option_ids | optionNames}]`)
 */
function notionOptions(
  prop: Record<string, unknown>,
  type: string,
): TodoStatusOption[] {
  const body = asRecord(prop[type]) ?? prop;
  const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]) : []);
  const name = (v: unknown) => asString(v) ?? asString(asRecord(v)?.name);

  // Official Notion MCP status schema: groups is an object keyed by group name (to_do, in_progress, complete).
  const groupsObj = !Array.isArray(body.groups) ? asRecord(body.groups) : null;

  if (groupsObj && !Array.isArray(body.options)) {
    const preferredOrder = ['to_do', 'in_progress', 'complete'];
    const keys = [
      ...preferredOrder.filter(k => k in groupsObj),
      ...Object.keys(groupsObj).filter(k => !preferredOrder.includes(k)),
    ];

    const entries: Array<{id?: string; label: string; group?: string}> = [];

    for (const groupName of keys) {
      for (const item of list(groupsObj[groupName])) {
        const label = name(item);
        if (!label) continue;
        entries.push({
          id: asString(asRecord(item)?.id),
          label,
          group: groupName,
        });
      }
    }

    return deduplicateStatusOptions(entries);
  }

  // Select property or REST API status shape: options array + optional groups array.
  const options = list(body.options).map(o => ({
    id: asString(asRecord(o)?.id),
    label: name(o),
  }));

  const groups = new Map<string, string>();

  for (const g of list(body.groups).map(asRecord)) {
    const group = asString(g?.name);
    if (!g || !group) continue;

    for (const member of [
      ...list(g.optionNames),
      ...list(g.option_names),
      ...list(g.options),
      ...list(g.optionIds),
      ...list(g.option_ids),
    ]) {
      const label =
        options.find(o => o.id && o.id === member)?.label ?? name(member);

      if (label) groups.set(label.toLowerCase(), group);
    }
  }

  return deduplicateStatusOptions(
    options.flatMap(({id, label}) =>
      label ? [{id, label, group: groups.get(label.toLowerCase())}] : [],
    ),
  );
}

/** Extract property schema and optional database name from a notion-fetch block or object. */
function notionSchemaAndName(
  value: unknown,
  out: {schema: NotionSchema; name?: string} = {schema: new Map()},
  depth = 0,
): {schema: NotionSchema; name?: string} {
  if (depth > 6) return out;

  if (typeof value === 'string') {
    for (const part of value.split('<data-source-state>').slice(1)) {
      const body = part.split('</data-source-state>')[0] ?? '';
      notionSchemaAndName(parseJsonLoose(body.trim()), out, depth + 1);
    }

    return out;
  }

  if (Array.isArray(value)) {
    for (const v of value) notionSchemaAndName(v, out, depth + 1);

    return out;
  }

  const obj = asRecord(value);
  if (!obj) return out;

  if (!out.name) {
    const candidate = asString(obj.name) ?? asString(obj.title);
    if (candidate) out.name = candidate;
  }

  const own = ['schema', 'properties'].filter(key => asRecord(obj[key]));

  for (const key of own) {
    for (const [propName, propVal] of Object.entries(
      asRecord(obj[key]) ?? {},
    )) {
      const prop = asRecord(propVal);
      const type = asString(prop?.type)?.toLowerCase();

      if (prop && type) {
        const readOnly = prop.readOnly === true || prop.read_only === true;
        out.schema.set(propName, {
          type,
          readOnly,
          options: readOnly ? [] : notionOptions(prop, type),
        });
      }
    }
  }

  // Stop descending once we hit this data source's own schema (don't bleed into relation targets).
  if (own.length > 0) return out;
  for (const v of Object.values(obj)) notionSchemaAndName(v, out, depth + 1);

  return out;
}

function notionSource(url: string, value: unknown): NotionDataSource {
  const {schema, name} = notionSchemaAndName(value);

  return {url, name, schema: schema.size > 0 ? schema : null};
}

/** Data sources listed by a notion-fetch result, each scoped to its own <data-source> tag or object. */
function notionDataSources(
  text: string,
  structured: unknown,
): NotionDataSource[] {
  const out = new Map<string, NotionDataSource>();

  const visit = (value: unknown, depth: number) => {
    if (depth > 6) return;

    if (typeof value === 'string') {
      const tags = [...value.matchAll(NOTION_DATA_SOURCE_TAG)];

      tags.forEach(([, url = ''], i) => {
        const block = value.slice(tags[i]?.index, tags[i + 1]?.index);
        out.set(url, notionSource(url, block));
      });

      return;
    }

    if (Array.isArray(value)) {
      for (const v of value) visit(v, depth + 1);

      return;
    }

    const obj = asRecord(value);
    if (!obj) return;
    const url = asString(obj.url);

    if (url?.startsWith('collection://')) {
      out.set(url, notionSource(url, obj));

      return;
    }

    for (const v of Object.values(obj)) visit(v, depth + 1);
  };

  visit(parseJsonLoose(text) ?? text, 0);
  visit(structured, 0);

  return [...out.values()];
}

function notionPeopleProps(
  row: Record<string, unknown>,
  schema: NotionSchema | null,
): string[] {
  const people = (
    schema
      ? [...schema]
          .filter(([, prop]) => NOTION_PEOPLE_TYPES.has(prop.type))
          .map(([name]) => name)
      : Object.keys(row)
  ).filter(name => !NOTION_NOT_ASSIGNEE.test(notionWords(name)));

  const named = (pattern: RegExp) =>
    people.filter(name => pattern.test(notionWords(name)));

  const exact = named(NOTION_ASSIGNEE_EXACT);
  const sure = schema
    ? exact
    : exact.filter(name =>
        NOTION_PERSON_REF.test(JSON.stringify(row[name] ?? '')),
      );

  if (sure.length > 0) return sure;

  const like = people.filter(
    name =>
      exact.includes(name) || NOTION_ASSIGNEE_LIKE.test(notionWords(name)),
  );

  return like.length > 0 || !schema ? like : people;
}

function notionStatusProp(
  names: string[],
  schema: NotionSchema | null,
): string | undefined {
  const typed = (n: string) => schema?.get(n)?.type;

  if (!schema) {
    return (
      names.find(n => n.trim().toLowerCase() === 'status') ??
      names.find(n => NOTION_STATUS_NAME.test(n.trim()))
    );
  }

  return (
    names.find(n => typed(n) === 'status') ??
    names.find(
      n => typed(n) === 'select' && NOTION_STATUS_NAME.test(n.trim()),
    ) ??
    names.find(n => typed(n) === 'checkbox' && NOTION_DONE_NAME.test(n.trim()))
  );
}

function notionStatus(
  raw: unknown,
  checkbox: boolean,
  options: TodoStatusOption[] = [],
): TodoStatusOption | undefined {
  if (checkbox) {
    const done = raw === true || raw === '__YES__' || raw === 'true';

    return NOTION_DEFAULT_STATUSES[done ? 2 : 0];
  }

  const label = asString(raw) ?? asString(asRecord(raw)?.name);

  if (!label) {
    return (
      options.find(s => s.type === 'unstarted') ?? NOTION_DEFAULT_STATUSES[0]
    );
  }

  return (
    options.find(s => s.label === label) ??
    options.find(s => s.label.toLowerCase() === label.toLowerCase()) ??
    notionStatusOption(label)
  );
}

function notionTitle(
  row: Record<string, unknown>,
  schema: NotionSchema | null,
): string | undefined {
  const titleProp = schema
    ? [...schema].find(([, prop]) => prop.type === 'title')?.[0]
    : undefined;

  const name =
    titleProp ??
    Object.keys(row).find(n => NOTION_TITLE_NAMES.includes(n.toLowerCase()));

  return name ? asString(row[name]) : undefined;
}

function notionDueDate(
  row: Record<string, unknown>,
  schema: NotionSchema | null,
): string | null {
  const dateProps = schema
    ? [...schema].filter(([, prop]) => prop.type === 'date').map(([n]) => n)
    : Object.keys(row)
        .filter(k => k.startsWith('date:') && k.endsWith(':start'))
        .map(k => k.slice('date:'.length, -':start'.length));

  const dueProp =
    dateProps.find(n => NOTION_DUE_NAME.test(n)) ??
    (dateProps.length === 1 ? dateProps[0] : undefined);

  if (!dueProp) return null;

  const raw =
    asString(row[`date:${dueProp}:start`]) ??
    asString(row[dueProp]) ??
    asString(asRecord(row[dueProp])?.start);

  if (!raw) return null;

  // Normalize ISO datetime to YYYY-MM-DD so it matches other sources.
  const dateOnly = raw.match(/^(\d{4}-\d{2}-\d{2})/)?.[1];

  return dateOnly ?? raw;
}

function notionPriority(
  row: Record<string, unknown>,
  schema: NotionSchema | null,
): string | null {
  const prop = schema
    ? [...schema].find(
        ([n, p]) =>
          (p.type === 'select' || p.type === 'status') &&
          NOTION_PRIORITY_NAME.test(n.trim()),
      )?.[0]
    : Object.keys(row).find(n => NOTION_PRIORITY_NAME.test(n.trim()));

  if (!prop) return null;

  return asString(row[prop]) ?? asString(asRecord(row[prop])?.name) ?? null;
}

/** Build a server-side person_contains=me filter for rows mode when schema confirms person columns. */
function buildMeFilter(
  source: NotionDataSource,
): Record<string, unknown> | undefined {
  if (!source.schema) return undefined;
  const cols = notionPeopleProps({}, source.schema);
  if (cols.length === 0) return undefined;

  return {
    type: 'group',
    operator: 'or',
    filters: cols.map(property => ({
      type: 'property',
      property,
      propertyType: 'person',
      operator: 'person_contains',
      value: {type: 'relative', value: 'me'},
    })),
  };
}

function notionRowRecord(
  row: Record<string, unknown>,
  source: NotionDataSource,
  self: NotionSelf | null,
  requireAssigned: boolean,
  now: number,
): RemoteTodoRecord | null {
  if (requireAssigned && self) {
    const me = notionIdKey(self.id);
    const assigned = notionPeopleProps(row, source.schema).some(name =>
      notionIdKey(JSON.stringify(row[name] ?? '')).includes(me),
    );

    if (!assigned) return null;
  }

  const externalId = notionPageId(row);
  const title = notionTitle(row, source.schema);
  if (!externalId || !title) return null;

  const statusProp = notionStatusProp(
    source.schema ? [...source.schema.keys()] : Object.keys(row),
    source.schema,
  );

  const prop = statusProp ? source.schema?.get(statusProp) : undefined;
  const readOnly = prop?.readOnly === true;
  const checkbox = prop?.type === 'checkbox';
  const options = readOnly
    ? []
    : checkbox
      ? NOTION_CHECKBOX_STATUSES
      : (prop?.options ?? []);

  const remoteStatus = notionStatus(
    statusProp ? row[statusProp] : undefined,
    checkbox,
    options,
  );

  return {
    externalId,
    url: asString(row.url),
    title,
    remoteStatus,
    completed:
      remoteStatus?.type === 'completed' || remoteStatus?.type === 'canceled',
    remoteDue: notionDueDate(row, source.schema),
    priority: notionPriority(row, source.schema),
    team: source.name ?? null,
    assignee: requireAssigned ? (self?.name ?? null) : null,
    statusOptions: options,
    statusProperty:
      statusProp && options.length > 0 && !readOnly
        ? {name: statusProp, checkbox}
        : undefined,
    updatedAt: now,
  };
}

function notionMissing(found: {
  databases: number;
  sources: number;
  truncated: boolean;
  items: number;
}): string | undefined {
  const missing = [
    found.databases > NOTION_MAX_DATABASES &&
      `only the first ${NOTION_MAX_DATABASES} databases the search found were read`,
    found.sources > NOTION_MAX_SOURCES &&
      `only ${NOTION_MAX_SOURCES} of the ${found.sources} task data sources were read`,
    found.truncated &&
      `only the first ${NOTION_ROW_LIMIT * NOTION_MAX_ROW_PAGES} rows of each task data source were read`,
    found.items > NOTION_MAX_ITEMS &&
      `only ${NOTION_MAX_ITEMS} of your ${found.items} assigned tasks are shown`,
  ].filter((reason): reason is string => typeof reason === 'string');

  return missing.length > 0
    ? `Some assigned Notion tasks may be missing: ${missing.join('; ')}.`
    : undefined;
}

/** Query one or more data sources in rows mode with server-side me-filter when schema allows. */
async function queryNotionSources(
  mcp: McpService,
  server: string,
  rowsTool: string,
  sources: NotionDataSource[],
  self: NotionSelf,
  counts: {databases: number; totalSources: number},
): Promise<AdapterSyncResult> {
  const now = Date.now();
  const items = new Map<string, RemoteTodoRecord>();
  let truncated = false;

  for (const source of sources) {
    const filter = buildMeFilter(source);
    let cursor: string | undefined;

    for (let page = 0; page < NOTION_MAX_ROW_PAGES; page++) {
      const res = await mcp.callToolRaw(server, rowsTool, {
        data: {
          mode: 'rows',
          data_source_url: source.url,
          limit: NOTION_ROW_LIMIT,
          ...(filter ? {filter} : {}),
          ...(cursor ? {start_cursor: cursor} : {}),
        },
      });

      if (!res.ok) return notionFailure(res);

      const parsed = parseJsonLoose(res.text, res.structuredContent);

      for (const row of extractArray(parsed, ['results', 'rows', 'items'])) {
        const r = asRecord(row);
        const rec = r && notionRowRecord(r, source, self, true, now);
        if (rec && !items.has(rec.externalId)) items.set(rec.externalId, rec);
      }

      const more = asRecord(parsed)?.has_more === true;
      cursor = more ? asString(asRecord(parsed)?.next_cursor) : undefined;

      if (!cursor) {
        truncated ||= more;
        break;
      }

      if (page === NOTION_MAX_ROW_PAGES - 1) truncated = true;
    }
  }

  return {
    items: [...items.values()]
      .sort((a, b) => Number(a.completed) - Number(b.completed))
      .slice(0, NOTION_MAX_ITEMS),
    connectionState: 'connected',
    error: notionMissing({
      databases: counts.databases,
      sources: counts.totalSources,
      truncated,
      items: items.size,
    }),
  };
}

function notionViewId(url: string): string | undefined {
  const fromQuery = /[?&]v=([0-9a-f-]{32,36})/i.exec(url)?.[1];
  const fromScheme = /^view:\/\/([0-9a-f-]{32,36})/i.exec(url)?.[1];
  const raw = fromQuery ?? fromScheme;

  return raw ? raw.replace(/-/g, '').toLowerCase() : undefined;
}

function sharedTitleSchema(
  dataSources: NotionDataSource[],
): NotionSchema | null {
  let sharedTitle: string | null = null;

  for (const ds of dataSources) {
    if (!ds.schema) return null;

    const titleProps = [...ds.schema.entries()]
      .filter(([, prop]) => prop.type === 'title')
      .map(([name]) => name);

    if (titleProps.length !== 1) return null;
    const titleName = titleProps[0]!;

    if (sharedTitle === null) {
      sharedTitle = titleName;
    } else if (sharedTitle !== titleName) {
      return null;
    }
  }

  if (!sharedTitle) return null;

  // Read-only title-only schema: preserves custom title reading while keeping status writes disabled.
  return new Map([[sharedTitle, {type: 'title', options: [], readOnly: true}]]);
}

function viewBlockHasId(body: string, viewId: string): boolean {
  const withoutState = body.replace(
    /<data-source-state>[\s\S]*?<\/data-source-state>/gi,
    '',
  );

  for (const vm of withoutState.matchAll(/<view\b[^>]*\burl="([^"]+)"/gi)) {
    const declaredId = notionViewId(vm[1] ?? '');
    if (declaredId === viewId) return true;
  }

  return false;
}

function resolveNotionViewSource(
  url: string,
  text: string,
  structured: unknown,
  dataSources: NotionDataSource[],
): NotionDataSource {
  if (dataSources.length === 1) return dataSources[0]!;

  const unwrapped =
    asString(asRecord(parseJsonLoose(text, structured))?.text) ?? text;

  if (dataSources.length > 1) {
    const viewId = notionViewId(url);

    if (viewId) {
      const matchedUrls = new Set<string>();

      for (const m of unwrapped.matchAll(
        /<data-source\b[^>]*\burl="(collection:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/data-source>/gi,
      )) {
        const dsUrl = m[1];
        const body = m[2] ?? '';

        if (dsUrl && viewBlockHasId(body, viewId)) {
          matchedUrls.add(dsUrl);
        }
      }

      if (matchedUrls.size === 1) {
        const [onlyUrl] = matchedUrls;
        const matched = dataSources.find(s => s.url === onlyUrl);
        if (matched) return matched;
      }
    }

    // Multiple data sources and the view's source is ambiguous: keep shared title reading, disable status writes.
    return {url, schema: sharedTitleSchema(dataSources)};
  }

  const stateBlocks = unwrapped.match(/<data-source-state>/gi);
  if (stateBlocks && stateBlocks.length > 1) return {url, schema: null};

  const {schema, name} = notionSchemaAndName(unwrapped);

  return {url, schema, name};
}

/** Sync rows from a user-supplied Notion database URL, collection:// URL, or saved view URL. */
async function syncNotionUrl(
  mcp: McpService,
  server: string,
  scopeUrl: string,
): Promise<AdapterSyncResult> {
  const url = scopeUrl.trim();
  const isView = isNotionViewUrl(url);
  const fetchTarget =
    isView && !url.startsWith('view://') ? stripViewParam(url) : url;

  const fetched = await mcp.callToolRaw(server, 'notion-fetch', {
    id: fetchTarget,
  });

  if (!fetched.ok) return notionFailure(fetched);

  const rowsTool = pickTool(mcp, server, ['notion-query-data-sources']);

  if (!rowsTool) {
    return notionEmpty(
      "This Notion connection can't query database rows. Update your Notion MCP connection or use a keyword search instead.",
    );
  }

  const dataSources = notionDataSources(
    fetched.text,
    fetched.structuredContent,
  );

  if (isView) {
    const primarySource = resolveNotionViewSource(
      url,
      fetched.text,
      fetched.structuredContent,
      dataSources,
    );

    const now = Date.now();
    const items = new Map<string, RemoteTodoRecord>();
    let cursor: string | undefined;
    let truncated = false;

    for (let page = 0; page < NOTION_MAX_ROW_PAGES; page++) {
      const res = await mcp.callToolRaw(server, rowsTool, {
        data: {
          mode: 'view',
          view_url: url,
          archive_status: 'active',
          page_size: NOTION_ROW_LIMIT,
          ...(cursor ? {start_cursor: cursor} : {}),
        },
      });

      if (!res.ok) return notionFailure(res);
      const parsed = parseJsonLoose(res.text, res.structuredContent);

      for (const row of extractArray(parsed, ['results', 'rows', 'items'])) {
        const r = asRecord(row);
        const rec = r && notionRowRecord(r, primarySource, null, false, now);
        if (rec && !items.has(rec.externalId)) items.set(rec.externalId, rec);
      }

      const more = asRecord(parsed)?.has_more === true;
      cursor = more ? asString(asRecord(parsed)?.next_cursor) : undefined;

      if (!cursor) {
        truncated ||= more;
        break;
      }

      if (page === NOTION_MAX_ROW_PAGES - 1) truncated = true;
    }

    return {
      items: [...items.values()]
        .sort((a, b) => Number(a.completed) - Number(b.completed))
        .slice(0, NOTION_MAX_ITEMS),
      connectionState: 'connected',
      error: notionMissing({
        databases: 1,
        sources: 1,
        truncated,
        items: items.size,
      }),
    };
  }

  const selfRes = await notionSelf(mcp, server);
  if (!('self' in selfRes)) return selfRes;

  if (!selfRes.self) {
    return notionEmpty(
      "Couldn't find your Notion user, so assigned tasks can't be shown.",
    );
  }

  const candidates =
    dataSources.length > 0
      ? dataSources
      : url.startsWith('collection://')
        ? [notionSource(url, fetched.text)]
        : [];

  if (candidates.length === 0) {
    return notionEmpty(
      "That Notion URL doesn't point to a database. Paste a Notion database or view URL in Task sources settings.",
    );
  }

  return queryNotionSources(
    mcp,
    server,
    rowsTool,
    candidates.slice(0, NOTION_MAX_SOURCES),
    selfRes.self,
    {databases: 1, totalSources: candidates.length},
  );
}

/** Auto-discover task databases via search and sync rows assigned to the connected user. */
async function syncNotionAssigned(
  mcp: McpService,
  server: string,
): Promise<AdapterSyncResult> {
  // First call starts an idle MCP server so its tools are populated before pickTool runs.
  const search = await mcp.callToolRaw(server, 'notion-search', {
    query: NOTION_TASK_DATABASE_QUERY,
    query_type: 'internal',
    page_size: 25,
  });

  if (!search.ok) return notionFailure(search);
  const rowsTool = pickTool(mcp, server, ['notion-query-data-sources']);

  if (!rowsTool) {
    return notionEmpty(
      "This Notion connection can't list database rows, so tasks assigned to you can't be shown. Switch Notion to Custom in Task sources to search pages instead.",
    );
  }

  const selfRes = await notionSelf(mcp, server);
  if (!('self' in selfRes)) return selfRes;

  if (!selfRes.self) {
    return notionEmpty(
      "Couldn't find your Notion user, so assigned tasks can't be shown.",
    );
  }

  const found = extractArray(
    parseJsonLoose(search.text, search.structuredContent),
    ['results', 'pages', 'items'],
  )
    .map(asRecord)
    .filter((r): r is Record<string, unknown> => r !== null)
    .map(r => ({r, type: asString(r.type) ?? asString(r.object) ?? ''}))
    .filter(({type}) => !type || NOTION_DATABASE_TYPE.test(type))
    .sort((a, b) => Number(!a.type) - Number(!b.type))
    .map(({r}) => r);

  const candidates = found.slice(0, NOTION_MAX_DATABASES);

  const fetched = await Promise.all(
    candidates.map(async r => {
      const id = asString(r.url) ?? asString(r.id);

      return id ? mcp.callToolRaw(server, 'notion-fetch', {id}) : null;
    }),
  ).then(all => all.filter(res => res !== null));

  const failedFetch =
    fetched.find(res => res.needsAuth) ?? fetched.find(res => !res.ok);

  if (failedFetch) return notionFailure(failedFetch);

  const taskSources = [
    ...new Map(
      fetched
        .flatMap(res => notionDataSources(res.text, res.structuredContent))
        .map(s => [s.url, s]),
    ).values(),
  ]
    .filter(
      s =>
        !s.schema ||
        (notionPeopleProps({}, s.schema).length > 0 &&
          notionStatusProp([...s.schema.keys()], s.schema) !== undefined),
    )
    .sort((a, b) => Number(!a.schema) - Number(!b.schema));

  if (taskSources.length === 0) {
    return notionEmpty(
      found.length > candidates.length
        ? `No Notion tasks database with a person and status property was among the first ${NOTION_MAX_DATABASES} databases found, so some assigned tasks may be missing. Paste your database URL in Task sources to sync it directly.`
        : 'No Notion tasks database with a person and status property was found. Paste a database URL in Task sources to sync a specific database.',
    );
  }

  return queryNotionSources(
    mcp,
    server,
    rowsTool,
    taskSources.slice(0, NOTION_MAX_SOURCES),
    selfRes.self,
    {databases: found.length, totalSources: taskSources.length},
  );
}

export const notionAdapter: TodoAdapter = {
  id: 'notion',
  connectionState: mcp => mcpConnectionState(mcp, 'notion'),
  async sync(mcp, config) {
    const server = config.mcpServer ?? 'notion';
    const scope = config.scope?.trim();

    if (!scope || scope === 'assigned-to-me') {
      return syncNotionAssigned(mcp, server);
    }

    if (isNotionUrlScope(scope)) {
      return syncNotionUrl(mcp, server, scope);
    }

    // Custom keyword search: return matching pages (drop databases), read-only status.
    const res = await mcp.callToolRaw(server, 'notion-search', {
      query: scope,
      query_type: 'internal',
    });

    if (!res.ok) return notionFailure(res);

    const parsed = parseJsonLoose(res.text, res.structuredContent);
    const rows = extractArray(parsed, ['results', 'pages', 'items']);
    const now = Date.now();
    const items: RemoteTodoRecord[] = [];

    for (const row of rows) {
      if (items.length >= 30) break;
      const r = asRecord(row);
      if (!r) continue;
      const type = asString(r.type) ?? asString(r.object) ?? '';
      if (NOTION_DATABASE_TYPE.test(type)) continue;
      const externalId = asString(r.id);
      const title = asString(r.title);
      if (!externalId || !title) continue;
      const remoteStatus = notionStatus(
        r.status ?? asRecord(r.properties)?.Status,
        false,
      );

      items.push({
        externalId,
        url: asString(r.url),
        title,
        notes: asString(r.highlight),
        remoteStatus,
        completed:
          remoteStatus?.type === 'completed' ||
          remoteStatus?.type === 'canceled',
        statusOptions: [],
        updatedAt: now,
      });
    }

    return {items, connectionState: 'connected'};
  },
  async update(mcp, config, item, patch) {
    if (!patch.statusId && patch.completed === undefined) return;
    const server = config.mcpServer ?? 'notion';
    const prop = item.statusProperty;
    const options = prop ? (item.statusOptions ?? []) : [];
    const done = (s: TodoStatusOption) =>
      s.type === 'completed' || s.type === 'canceled';

    const reopen = () =>
      options.find(s => s.type === 'unstarted') ?? options.find(s => !done(s));

    const complete = () =>
      options.find(
        s =>
          s.type === 'completed' &&
          NOTION_DONE_LABEL.test(notionWords(s.label)),
      ) ?? options.find(s => s.type === 'completed');

    const opt = patch.statusId
      ? options.find(s => s.id === patch.statusId)
      : patch.completed
        ? complete()
        : reopen();

    if (!prop || !opt) {
      throw new Error("This Notion task's status can't be changed here.");
    }

    const value = !prop.checkbox
      ? opt.label
      : opt.type === 'completed'
        ? '__YES__'
        : '__NO__';

    const res = await mcp.callToolRaw(server, 'notion-update-page', {
      page_id: item.externalId,
      command: 'update_properties',
      properties: {[prop.name]: value},
    });

    if (!res.ok) throw new Error(res.error ?? 'Failed to update Notion page.');

    return {remoteStatus: opt, completed: done(opt)};
  },
};
