/**
 * Learned skills: skills the agent writes and improves for one project, kept by the host in its data folder rather
 * than in the repository. Core defines what it needs from them; the host's `SkillStore` keeps them on disk.
 *
 * A scope's folder holds one folder per learned skill (`SKILL.md` and its scripts, nothing else), and hidden beside
 * them what is kept about every skill the project uses, learned or not:
 *
 * ```
 * <scope>/
 *   <name>/SKILL.md, scripts…
 *   .meta/<name>/notes.md      lessons from using it, newest last
 *   .meta/<name>/runs.jsonl    one line per use and how it went
 *   .meta/<name>/evals.jsonl   real cases it was used on, to check changes against
 *   .meta/<name>/history.jsonl every change to its files, to undo
 *   .state/<name>/             what its scripts keep between runs; the only part the sandbox may write
 * ```
 */

/** Who changed a learned skill: the agent in a thread, the daily pass, or the user. */
type SkillActor = `thread:${string}` | `dream:${string}` | 'user';

/** One change to one file of a skill. `before` is null when the file was added, `after` when it was removed. */
export interface SkillRevision {
  id: string;
  skill: string;
  /** Relative to the skill's folder; `notes.md` for its notes. */
  file: string;
  before: string | null;
  after: string | null;
  actor: SkillActor;
  reason?: string;
  at: number;
  /** The skill's version after this change: how many changes `SKILL.md` has had. */
  version: number;
}

/**
 * Activity only, not a verdict: `used` means the turn finished uninterrupted and `corrected` means
 * the user redirected or stopped it. Only explicit feedback on a case verifies the result.
 */
type SkillOutcome = 'used' | 'corrected';

export interface SkillRun {
  at: number;
  threadId: string;
  /** The skill's version when it was loaded. */
  version: number;
  outcome: SkillOutcome;
  /** What the user said when they redirected the turn, clipped. */
  steer?: string;
  /** The agent noted on or changed the skill in that turn. */
  changed?: boolean;
}

/** A real case the skill was used on: what was asked, and how it went. */
export interface SkillEval {
  at: number;
  threadId: string;
  task: string;
  /** Version at load time. Older cases without one cannot be rated. */
  version?: number;
  /** A user-confirmed result. No feedback means unknown, even after an uninterrupted turn. */
  feedback?: {kind: 'verified'} | {kind: 'mistake'; expected: string};
  outcome: SkillOutcome;
  steer?: string;
}

export interface SkillWriteMeta {
  actor: SkillActor;
  reason?: string;
}

/** The learned skills of one project, and what is kept about every skill it uses. */
export interface LearnedSkills {
  /** The folder holding the learned skills, one folder each: a skill root. */
  readonly dir: string;
  /** Where a skill's scripts keep what they need between runs. */
  stateDir(name: string): string;
  /** The names of the learned skills. */
  names(): Promise<string[]>;
  /** A file of a learned skill, `SKILL.md` when not given; undefined when it has none. */
  read(name: string, file?: string): Promise<string | undefined>;
  /** The files of a learned skill besides `SKILL.md`. */
  files(name: string): Promise<string[]>;
  /** Writes `SKILL.md`, creating the skill when it's new. Returns the skill's new version. */
  writeSkill(
    name: string,
    fields: {description: string; body: string},
    meta: SkillWriteMeta,
  ): Promise<number>;
  writeFile(
    name: string,
    file: string,
    body: string,
    meta: SkillWriteMeta,
  ): Promise<void>;
  removeFile(name: string, file: string, meta: SkillWriteMeta): Promise<void>;
  /** Removes a learned skill; its files stay in history, so it can be brought back. */
  remove(name: string, meta: SkillWriteMeta): Promise<void>;
  /** The skill's version: how many times its `SKILL.md` was written. 0 for a skill this scope doesn't own. */
  version(name: string): Promise<number>;
  notes(name: string): Promise<string>;
  addNote(name: string, text: string, meta: SkillWriteMeta): Promise<void>;
  /** Replaces the notes, e.g. once the daily pass folded them into the skill. */
  setNotes(name: string, text: string, meta: SkillWriteMeta): Promise<void>;
  history(name: string): Promise<SkillRevision[]>;
  /** Puts `SKILL.md` back as it was at `version`. */
  restore(name: string, version: number, meta: SkillWriteMeta): Promise<void>;
  logRun(name: string, run: SkillRun): Promise<void>;
  runs(name: string): Promise<SkillRun[]>;
  addEval(name: string, ev: SkillEval): Promise<void>;
  evals(name: string): Promise<SkillEval[]>;
  /** Confirm one previously recorded case once, without creating an extra run. */
  recordFeedback(
    name: string,
    target: SkillEval,
    feedback: NonNullable<SkillEval['feedback']>,
  ): Promise<void>;
  /** Every skill anything is kept about: learned ones and the repo's or app's that were used or noted on. */
  tracked(): Promise<string[]>;
}

/** A `SKILL.md` with its frontmatter. The description is kept to one line, quoted so any character reads back. */
export function composeSkill(
  name: string,
  description: string,
  body: string,
): string {
  const line = description.replace(/\s+/g, ' ').trim();
  const quoted = `"${line.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

  return `---\nname: ${name}\ndescription: ${quoted}\n---\n\n${body.trim()}\n`;
}

/** Skill names: lowercase words joined by -, as folder names. */
export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Caps the store enforces, so a skill stays something the agent can read in one go. */
export const LEARNED_LIMITS = {
  skillChars: 20_000,
  notesChars: 8_000,
  noteChars: 1_000,
  fileBytes: 1_000_000,
  files: 40,
  skills: 50,
  runs: 200,
  evals: 20,
  history: 100,
  descriptionChars: 1_000,
} as const;
