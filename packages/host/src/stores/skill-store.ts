import {createHash, randomUUID} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import {dirname, join, normalize, sep} from 'node:path';

import {
  composeSkill,
  LEARNED_LIMITS,
  type LearnedSkills,
  SKILL_NAME,
  type SkillEval,
  type SkillRevision,
  type SkillRun,
  type SkillWriteMeta,
} from '@n8n-loop/core';
import {type MemoryScope, memoryScopeKey} from '@n8n-loop/protocol';

import {findSecrets} from '../secret-scan';
import {appendLineDurable, readLines, writeFileAtomic} from './durable-file';

/** The folder under the data folder that holds every project's learned skills. */
const SKILLS_DIR = 'skills';

/** A scope's folder name: readable, and unique even when two keys read the same once cleaned. */
export function scopeFolder(scope: MemoryScope): string {
  const key = memoryScopeKey(scope);
  const slug = key.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60);
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 8);

  return `${slug}-${hash}`;
}

const SKILL_FILE = 'SKILL.md';
const NOTES_FILE = 'notes.md';
/** In a meta folder whose name isn't the skill's own: the skill's name, so `tracked` can list it. */
const NAME_FILE = 'name';

/**
 * The folder under `.meta` for a skill's notes, runs, evals and history. A learned skill's is its name; any other
 * listed skill may be named anything (`n8n:reproduce-bug`), so its name is made folder-safe, starts with `_` so it
 * can't be a learned skill's name, and ends with a hash of the name so two that clean up alike stay apart.
 */
function metaKey(name: string): string {
  if (SKILL_NAME.test(name)) return name;
  if (!name.trim()) throw new Error("A skill's name can't be empty.");
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

  const hash = createHash('sha256').update(name).digest('hex').slice(0, 8);

  return `_${slug ? `${slug}-` : ''}${hash}`;
}

/**
 * The learned skills of every project, one `SkillStore` per memory scope (a project's, by its id), shared by its
 * worktrees. Writes to one scope run one at a time.
 */
export class SkillStores {
  private readonly stores = new Map<string, SkillStore>();

  constructor(
    private readonly dataDir: string,
    private readonly secrets: () => Iterable<string> = () => [],
  ) {}

  get root(): string {
    return join(this.dataDir, SKILLS_DIR);
  }

  for(scope: MemoryScope): SkillStore {
    const folder = scopeFolder(scope);
    let store = this.stores.get(folder);

    if (!store) {
      store = new SkillStore(join(this.root, folder), this.secrets);
      this.stores.set(folder, store);
    }

    return store;
  }

  /**
   * Hands one scope's learned skills to another; false when it has none. What the other already has of the same name
   * stays as it is, and the copy it would have replaced is left behind in the old folder.
   */
  move(from: MemoryScope, to: MemoryScope): boolean {
    const src = join(this.root, scopeFolder(from));
    const dest = join(this.root, scopeFolder(to));
    if (src === dest || !existsSync(src)) return false;

    mergeInto(src, dest);
    this.stores.delete(scopeFolder(from));
    this.stores.delete(scopeFolder(to));

    return true;
  }
}

/** Moves what's in `src` into `dest`, folder by folder, never over what `dest` has; removes `src` once empty. */
function mergeInto(src: string, dest: string): void {
  if (!existsSync(dest)) {
    renameSync(src, dest);

    return;
  }

  for (const name of listDir(src)) {
    const from = join(src, name);
    const to = join(dest, name);
    if (!existsSync(to)) renameSync(from, to);
    else if (statSync(from).isDirectory() && statSync(to).isDirectory())
      mergeInto(from, to);
  }

  if (listDir(src).length === 0) rmSync(src, {recursive: true});
  else
    console.warn(`[skills] learned skills left in ${src}: already in ${dest}.`);
}

/** One project's learned skills on disk; see `LearnedSkills` for the layout. */
export class SkillStore implements LearnedSkills {
  readonly dir: string;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    dir: string,
    private readonly secrets: () => Iterable<string> = () => [],
  ) {
    this.dir = dir;
  }

  stateDir(name: string): string {
    return join(this.dir, '.state', checkName(name));
  }

  /** The state folder of every skill, as one folder the sandbox can be given before any skill exists. */
  get stateRoot(): string {
    return join(this.dir, '.state');
  }

  private metaDir(name: string) {
    return join(this.dir, '.meta', metaKey(name));
  }

  /** Creates the skill's meta folder, noting its name in it when the folder's name isn't that. */
  private ensureMetaDir(name: string): string {
    const dir = this.metaDir(name);
    mkdirSync(dir, {recursive: true});

    if (metaKey(name) !== name && !existsSync(join(dir, NAME_FILE)))
      writeFileAtomic(join(dir, NAME_FILE), name);

    return dir;
  }

  private skillDir(name: string) {
    return join(this.dir, checkName(name));
  }

  /** Runs writes one after another, so two threads changing one skill don't interleave. */
  private serial<T>(fn: () => T | Promise<T>): Promise<T> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => undefined);

    return next;
  }

  async names(): Promise<string[]> {
    return listDir(this.dir)
      .filter(e => !e.startsWith('.') && SKILL_NAME.test(e))
      .filter(e => existsSync(join(this.dir, e, SKILL_FILE)))
      .sort();
  }

  async tracked(): Promise<string[]> {
    const metaRoot = join(this.dir, '.meta');
    const meta = listDir(metaRoot).flatMap(e => {
      if (SKILL_NAME.test(e)) return [e];

      try {
        const name = readFileSync(join(metaRoot, e, NAME_FILE), 'utf8');

        return metaKey(name) === e ? [name] : [];
      } catch {
        return [];
      }
    });

    return [...new Set([...(await this.names()), ...meta])].sort();
  }

  async read(name: string, file = SKILL_FILE): Promise<string | undefined> {
    try {
      return readFileSync(join(this.skillDir(name), checkFile(file)), 'utf8');
    } catch {
      return undefined;
    }
  }

  async files(name: string): Promise<string[]> {
    return walk(this.skillDir(name)).filter(f => f !== SKILL_FILE);
  }

  async version(name: string): Promise<number> {
    if (!SKILL_NAME.test(name)) return 0;
    if (!existsSync(join(this.skillDir(name), SKILL_FILE))) return 0;

    return lastSkillVersion(this.historySync(name));
  }

  writeSkill(
    name: string,
    fields: {description: string; body: string},
    meta: SkillWriteMeta,
  ): Promise<number> {
    return this.serial(async () => {
      checkName(name);
      const description = fields.description.trim();
      const body = fields.body.trim();
      if (!description) throw new Error('A skill needs a description.');
      if (!body) throw new Error('A skill needs steps in its body.');
      if (description.length > LEARNED_LIMITS.descriptionChars)
        throw new Error(
          `Keep the description under ${LEARNED_LIMITS.descriptionChars} characters.`,
        );
      const text = composeSkill(name, description, body);
      if (text.length > LEARNED_LIMITS.skillChars)
        throw new Error(
          `Keep a skill under ${LEARNED_LIMITS.skillChars} characters; move reference material to its own file with write_file.`,
        );
      this.refuseSecrets(text);
      const before = (await this.read(name)) ?? null;

      if (
        before === null &&
        (await this.names()).length >= LEARNED_LIMITS.skills
      )
        throw new Error(
          `This project has ${LEARNED_LIMITS.skills} learned skills, the most it keeps. Delete one it no longer needs first.`,
        );

      if (before === text) return this.version(name);
      const version = lastSkillVersion(this.historySync(name)) + 1;
      const file = join(this.skillDir(name), SKILL_FILE);
      mkdirSync(dirname(file), {recursive: true});
      writeFileAtomic(file, text);
      this.record(name, SKILL_FILE, before, text, meta, version);

      return version;
    });
  }

  writeFile(
    name: string,
    file: string,
    body: string,
    meta: SkillWriteMeta,
  ): Promise<void> {
    return this.serial(async () => {
      const rel = checkFile(file);
      if (rel === SKILL_FILE)
        throw new Error('Change SKILL.md with update, not write_file.');
      if (!(await this.names()).includes(name))
        throw new Error(`No learned skill named ${name}.`);
      if (Buffer.byteLength(body) > LEARNED_LIMITS.fileBytes)
        throw new Error(
          `Keep a skill's files under ${LEARNED_LIMITS.fileBytes / 1_000_000} MB.`,
        );
      this.refuseSecrets(body);
      const before = (await this.read(name, rel)) ?? null;

      if (
        before === null &&
        (await this.files(name)).length >= LEARNED_LIMITS.files
      )
        throw new Error(
          `A skill keeps at most ${LEARNED_LIMITS.files} files besides SKILL.md.`,
        );
      if (before === body) return;
      const path = join(this.skillDir(name), rel);
      mkdirSync(dirname(path), {recursive: true});
      writeFileAtomic(path, body);
      this.record(name, rel, before, body, meta);
    });
  }

  removeFile(name: string, file: string, meta: SkillWriteMeta): Promise<void> {
    return this.serial(async () => {
      const rel = checkFile(file);
      if (rel === SKILL_FILE)
        throw new Error('Delete the whole skill with delete, not remove_file.');
      const before = await this.read(name, rel);
      if (before === undefined) throw new Error(`${name} has no file ${rel}.`);
      rmSync(join(this.skillDir(name), rel), {force: true});
      this.record(name, rel, before, null, meta);
    });
  }

  remove(name: string, meta: SkillWriteMeta): Promise<void> {
    return this.serial(async () => {
      const dir = this.skillDir(name);
      if (!existsSync(join(dir, SKILL_FILE)))
        throw new Error(`No learned skill named ${name}.`);

      // Each file goes into history first, so the skill can be brought back whole.
      for (const rel of [SKILL_FILE, ...(await this.files(name))]) {
        const before = (await this.read(name, rel)) ?? null;
        const version =
          rel === SKILL_FILE
            ? lastSkillVersion(this.historySync(name)) + 1
            : undefined;

        this.record(name, rel, before, null, meta, version);
      }

      rmSync(dir, {recursive: true, force: true});
    });
  }

  async notes(name: string): Promise<string> {
    try {
      return readFileSync(join(this.metaDir(name), NOTES_FILE), 'utf8');
    } catch {
      return '';
    }
  }

  addNote(name: string, text: string, meta: SkillWriteMeta): Promise<void> {
    return this.serial(async () => {
      const note = text.replace(/\s+/g, ' ').trim();
      if (!note) throw new Error('A note needs text.');
      if (note.length > LEARNED_LIMITS.noteChars)
        throw new Error(
          `Keep a note under ${LEARNED_LIMITS.noteChars} characters.`,
        );
      this.refuseSecrets(note);
      const before = await this.notes(name);
      const date = new Date().toISOString().slice(0, 10);
      let after = `${before.trimEnd()}${before.trim() ? '\n' : ''}- ${date}: ${note}\n`;

      // Over the cap, the oldest notes go first: the daily pass folds them in before that usually.
      while (after.length > LEARNED_LIMITS.notesChars) {
        const cut = after.indexOf('\n- ', 1);
        if (cut < 0) break;
        after = after.slice(cut + 1);
      }

      this.writeNotes(name, before, after, meta);
    });
  }

  setNotes(name: string, text: string, meta: SkillWriteMeta): Promise<void> {
    return this.serial(async () => {
      const after = text.trim() ? `${text.trim()}\n` : '';
      if (after.length > LEARNED_LIMITS.notesChars)
        throw new Error(
          `Keep notes under ${LEARNED_LIMITS.notesChars} characters.`,
        );
      this.refuseSecrets(after);
      const before = await this.notes(name);
      if (before === after) return;
      this.writeNotes(name, before, after, meta);
    });
  }

  private writeNotes(
    name: string,
    before: string,
    after: string,
    meta: SkillWriteMeta,
  ) {
    const path = join(this.ensureMetaDir(name), NOTES_FILE);

    if (after) writeFileAtomic(path, after);
    else rmSync(path, {force: true});
    this.record(name, NOTES_FILE, before || null, after || null, meta);
  }

  async history(name: string): Promise<SkillRevision[]> {
    return this.historySync(name);
  }

  private historySync(name: string): SkillRevision[] {
    return readLines<SkillRevision>(join(this.metaDir(name), 'history.jsonl'));
  }

  /** Adds a revision, keeping the newest `LEARNED_LIMITS.history`. `version` is the skill's version after it. */
  private record(
    name: string,
    file: string,
    before: string | null,
    after: string | null,
    meta: SkillWriteMeta,
    version?: number,
  ) {
    const path = join(this.ensureMetaDir(name), 'history.jsonl');
    const revision: SkillRevision = {
      id: randomUUID(),
      skill: name,
      file,
      before,
      after,
      actor: meta.actor,
      ...(meta.reason && {reason: meta.reason}),
      at: Date.now(),
      version: version ?? lastSkillVersion(this.historySync(name)),
    };

    appendLineDurable(path, JSON.stringify(revision));
    trimLog(path, LEARNED_LIMITS.history);
  }

  restore(name: string, version: number, meta: SkillWriteMeta): Promise<void> {
    return this.serial(async () => {
      const history = this.historySync(name);
      const at = history.findLast(
        r => r.file === SKILL_FILE && r.version === version && r.after !== null,
      );

      if (!at)
        throw new Error(
          `${name} has no version ${version} to restore${history.length ? '' : ': it has no history'}.`,
        );
      const current = (await this.read(name)) ?? null;
      if (current === at.after) return;
      const next = lastSkillVersion(history) + 1;
      const file = join(this.skillDir(name), SKILL_FILE);
      mkdirSync(dirname(file), {recursive: true});
      writeFileAtomic(file, at.after!);
      this.record(
        name,
        SKILL_FILE,
        current,
        at.after,
        {...meta, reason: meta.reason ?? `Restored version ${version}.`},
        next,
      );

      // A deleted skill comes back with the files it had when it was removed.
      if (current === null) {
        const removed = history.filter(
          r =>
            r.file !== SKILL_FILE &&
            r.file !== NOTES_FILE &&
            r.after === null &&
            r.before !== null,
        );

        const lastRemoval = history.findLast(
          r => r.file === SKILL_FILE && r.after === null,
        );

        for (const r of removed) {
          if (!lastRemoval || r.at < lastRemoval.at - 1000) continue;
          if (existsSync(join(this.skillDir(name), r.file))) continue;
          const path = join(this.skillDir(name), r.file);
          mkdirSync(dirname(path), {recursive: true});
          writeFileAtomic(path, r.before!);
          this.record(name, r.file, null, r.before, meta, next);
        }
      }
    });
  }

  logRun(name: string, run: SkillRun): Promise<void> {
    return this.serial(() => {
      const path = join(this.ensureMetaDir(name), 'runs.jsonl');
      const {steer, ...activity} = run;
      const safe =
        steer && findSecrets(steer, this.secrets()).length ? activity : run;

      appendLineDurable(path, JSON.stringify(safe));
      trimLog(path, LEARNED_LIMITS.runs);
    });
  }

  async runs(name: string): Promise<SkillRun[]> {
    return readLines<SkillRun>(join(this.metaDir(name), 'runs.jsonl'));
  }

  addEval(name: string, ev: SkillEval): Promise<void> {
    return this.serial(() => {
      const path = join(this.ensureMetaDir(name), 'evals.jsonl');
      const clean: SkillEval = {
        at: ev.at,
        threadId: ev.threadId,
        version: ev.version,
        outcome: ev.outcome,
        task: ev.task.slice(0, 2000),
        ...(ev.steer && {steer: ev.steer.slice(0, 1000)}),
      };

      // A case with a secret in it isn't kept.
      if (
        findSecrets(`${clean.task}\n${clean.steer ?? ''}`, this.secrets())
          .length
      )
        return;
      // Rewrite this small window atomically. An append after a torn last line would lose the new case too.
      const cases = [...readCases(path), clean];
      // Reserve half of the window for rated cases so ordinary activity doesn't crowd them out.
      const max = LEARNED_LIMITS.evals;

      let keep = cases;

      if (cases.length > max) {
        const rated = new Set(
          cases.filter(e => e.feedback).slice(-Math.floor(max / 2)),
        );

        const recent = cases
          .filter(e => !rated.has(e))
          .slice(-(max - rated.size));

        const newest = new Set(recent);
        keep = cases.filter(e => rated.has(e) || newest.has(e));
      }

      writeFileAtomic(path, keep.map(e => `${JSON.stringify(e)}\n`).join(''));
    });
  }

  async evals(name: string): Promise<SkillEval[]> {
    return readCases(join(this.metaDir(name), 'evals.jsonl'));
  }

  recordFeedback(
    name: string,
    target: SkillEval,
    feedback: NonNullable<SkillEval['feedback']>,
  ): Promise<void> {
    return this.serial(async () => {
      const cases = await this.evals(name);
      const last = (await this.runs(name)).findLast(
        r => r.threadId === target.threadId,
      );

      const item = cases.findLast(e => e.threadId === target.threadId);

      if (
        !item?.version ||
        item.feedback ||
        item.at !== last?.at ||
        item.version !== last.version ||
        item.at !== target.at ||
        item.version !== target.version ||
        item.task !== target.task
      )
        throw new Error('This skill use is no longer available for feedback.');

      if (feedback.kind === 'mistake') {
        if (
          !feedback.expected.trim() ||
          feedback.expected.length > LEARNED_LIMITS.noteChars
        )
          throw new Error(
            'Provide a short description of the expected behavior.',
          );

        this.refuseSecrets(feedback.expected);
      }

      item.feedback = feedback;
      writeFileAtomic(
        join(this.metaDir(name), 'evals.jsonl'),
        cases.map(e => `${JSON.stringify(e)}\n`).join(''),
      );
    });
  }

  private refuseSecrets(text: string) {
    const kinds = findSecrets(text, this.secrets());
    if (kinds.length)
      throw new Error(
        `Not saved: it looks like it contains a secret (${[...new Set(kinds)].join(', ')}). Refer to it by the name of the setting or environment variable instead.`,
      );
  }
}

/** Unlike a revision log, cases are independent. Recover valid rows on either side of a damaged line. */
function readCases(path: string): SkillEval[] {
  if (!existsSync(path)) return [];
  const cases: SkillEval[] = [];

  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line) continue;

    try {
      const item = JSON.parse(line) as SkillEval;
      if (
        typeof item?.task === 'string' &&
        typeof item.threadId === 'string' &&
        Number.isFinite(item.at)
      )
        cases.push(item);
    } catch {
      // Skip just this row. The next write repairs the file.
    }
  }

  return cases;
}

/** The skill version the history ends at: its last `SKILL.md` revision's, 0 when none. */
function lastSkillVersion(history: readonly SkillRevision[]): number {
  return history.findLast(r => r.file === SKILL_FILE)?.version ?? 0;
}

function checkName(name: string): string {
  if (!SKILL_NAME.test(name))
    throw new Error(
      `${JSON.stringify(name)} isn't a skill name: lowercase words joined by -.`,
    );

  return name;
}

/** A file path inside a skill's folder: relative, without `..` or hidden parts. */
function checkFile(file: string): string {
  const rel = normalize(file.trim()).split(sep).join('/');
  const parts = rel.split('/');

  if (
    !rel ||
    rel.startsWith('/') ||
    /^[A-Za-z]:/.test(rel) ||
    parts.some(p => !p || p === '..' || p === '.' || p.startsWith('.'))
  )
    throw new Error(
      `${JSON.stringify(file)} isn't a path inside the skill's folder, e.g. scripts/check.mjs.`,
    );

  return rel;
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Every file under `dir`, relative to it, skipping hidden ones. */
function walk(dir: string, prefix = ''): string[] {
  const out: string[] = [];

  for (const entry of listDir(dir).sort()) {
    if (entry.startsWith('.')) continue;
    const path = join(dir, entry);
    const rel = prefix ? `${prefix}/${entry}` : entry;

    try {
      if (statSync(path).isDirectory()) out.push(...walk(path, rel));
      else out.push(rel);
    } catch {
      // Gone between listing and reading.
    }
  }

  return out;
}

/** Keeps a log to its newest `max` lines, rewriting it only once it's half again as long, so appends stay cheap. */
function trimLog(path: string, max: number) {
  const lines = readFileSync(path, 'utf8').split('\n').filter(Boolean);
  if (lines.length <= max * 1.5) return;
  writeFileAtomic(path, `${lines.slice(-max).join('\n')}\n`);
}
