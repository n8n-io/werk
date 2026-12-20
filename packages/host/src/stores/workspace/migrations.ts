import {DEFAULT_BOARD_STAGES} from '@n8n-werk/protocol/host-api/board';

import {migrateLegacySources, type StoredWorktree} from '../../sources';
import type {
  Selection,
  StoredProject,
  StoredThreadMeta,
  ThreadMeta,
} from './types';

/**
 * 1 (absent) stored `folders` on projects; 2 stores `artifacts`; 3 drops the branch each thread was tied to;
 * 4 renames `artifacts` to `sources`; 5 adds the gated Prepare PR stage to existing 3-stage preset boards;
 * 6 upgrades unmodified preset Prepare, Proof, and Prepare PR prompts to require real proof and PR/ticket publishing.
 */
export const WORKSPACE_VERSION = 6;

const LEGACY_PREPARE_PROMPT_V5 = [
  'Before writing production code, establish high-confidence baseline evidence and a clear implementation approach for the builder. Do not implement production code in Prepare (including while addressing Prepare bot feedback).',
  '',
  '- Bug fixes: reproduce the issue up to 3 ways (automated tests, standalone scripts, and the running app; stronger with all 3) and capture baseline failure evidence (logs, stack traces, outputs, and for any UI or interactive issue, a before video or screenshots from the running app so Proof has real baseline visuals to compare against).',
  '- New features: gather the relevant codebase context, constraints, prior decisions, and edge cases needed to design the feature.',
  '- Approach: outline which files or abstractions should own the change, which existing patterns to reuse, and why this fixes the root cause rather than patching a symptom.',
  '',
  'Explain what you found and verified in short, clear, readable terms without unnecessary prose. Address any relevant gaps raised by stage bots, then move this thread to Build with loop_board.',
].join('\n');

const LEGACY_PROOF_PROMPT = [
  'Collect concrete before/after proof for human review: videos, screenshots, interactive previews, benchmarks, and check or test outputs. Visual proof is essential for the end user to agree that the change actually fixes their issue.',
  '',
  'For any UI, visual, or user-facing behavior change, showcase before/after videos, screenshots, or an interactive comparison in a live preview card using show_page (build a folder in this thread’s pages folder with the video/image assets and an index.html comparison page, then pass dir to show_page) so the user can watch and inspect the fix directly in the UI. Pair it with show_view for scannable check results, metrics, and clickable links, and use interactive show_page previews or other UI elements whenever they help the user verify the outcome. Do not rely on prose or metrics tables alone when the user needs to see the behavior.',
  '',
  'Keep accompanying text brief and clear without unnecessary prose, with easy access to links, file paths, assets, or other evidence. Address any gaps raised by stage bots, then call loop_board with action "move" to mark the task done.',
].join('\n');

const LEGACY_PROOF_PROMPT_V5 = [
  'Collect concrete before/after proof for human review: videos, screenshots, interactive previews, benchmarks, and check or test outputs. Visual proof is essential for the end user to agree that the change actually fixes their issue.',
  '',
  'For any UI, visual, or user-facing behavior change, showcase before/after videos, screenshots, or an interactive comparison in a live preview card using show_page (build a folder in this thread’s pages folder with the video/image assets and an index.html comparison page, then pass dir to show_page) so the user can watch and inspect the fix directly in the UI. Pair it with show_view for scannable check results, metrics, and clickable links, and use interactive show_page previews or other UI elements whenever they help the user verify the outcome. Do not rely on prose or metrics tables alone when the user needs to see the behavior.',
  '',
  'Keep accompanying text brief and clear without unnecessary prose, with easy access to links, file paths, assets, or other evidence. Address any gaps raised by stage bots, then move this thread to Prepare PR with loop_board (it will pause for user approval before PR preparation begins).',
].join('\n');

const LEGACY_PREPARE_PR_PROMPT_V5 = [
  'Prepare the pull request and shepherd it until CI and reviews are green.',
  '',
  '- Ticket: create a ticket if one does not already exist for this work, and assign it to yourself.',
  '- Branch and PR: create or rename the branch from the ticket if not already using one, push it, and open the PR.',
  '- CI and reviews: keep an eye on CI checks and review comments from Devhub or Cubic, and address any valid feedback.',
  '- Do not stop until CI is green on both tests and reviews. Once everything is green and ready, ping the user with the PR and ticket links and call loop_board with action "move" to mark the task done.',
].join('\n');

const LEGACY_STAGE_PROMPTS: Record<string, readonly string[]> = {
  prepare: [LEGACY_PREPARE_PROMPT_V5],
  proof: [LEGACY_PROOF_PROMPT, LEGACY_PROOF_PROMPT_V5],
  'prepare-pr': [LEGACY_PREPARE_PR_PROMPT_V5],
};

function migrateBoardStagePrompts(
  board: StoredProject['board'],
): StoredProject['board'] {
  if (!board?.stages?.length) return board;

  let changed = false;
  const stages = board.stages.map(stage => {
    const legacy = LEGACY_STAGE_PROMPTS[stage.id];
    if (!legacy?.includes(stage.prompt.trim())) return stage;

    const currentDefault = DEFAULT_BOARD_STAGES.find(s => s.id === stage.id);
    if (!currentDefault) return stage;

    changed = true;

    return {...stage, prompt: currentDefault.prompt};
  });

  return changed ? {...board, stages} : board;
}

function migratePresetBoard(
  board: StoredProject['board'],
): StoredProject['board'] {
  if (!board?.stages?.length) return board;

  const isLegacyThreeStagePreset =
    board.stages.length === 3 &&
    board.stages[0]?.id === 'prepare' &&
    board.stages[1]?.id === 'build' &&
    board.stages[2]?.id === 'proof';

  if (!isLegacyThreeStagePreset) return board;

  const defaultProof = DEFAULT_BOARD_STAGES.find(s => s.id === 'proof');
  const defaultPreparePr = DEFAULT_BOARD_STAGES.find(
    s => s.id === 'prepare-pr',
  );

  if (!defaultProof || !defaultPreparePr) return board;

  const proofStage = board.stages[2]!;
  const updatedProof = {
    ...proofStage,
    gate: 'you' as const,
    prompt:
      proofStage.prompt.trim() === LEGACY_PROOF_PROMPT
        ? defaultProof.prompt
        : proofStage.prompt,
  };

  return {
    ...board,
    stages: [
      board.stages[0]!,
      board.stages[1]!,
      updatedProof,
      {...defaultPreparePr},
    ],
  };
}

/** workspace.json as it's written. */
export interface StoredWorkspace extends Selection {
  version: number;
  projects: StoredProject[];
  threads: StoredThreadMeta[];
}

/** Brings a file an older copy of the app wrote up to WORKSPACE_VERSION. */
export function migrateWorkspace(data: StoredWorkspace): StoredWorkspace {
  const projects = data.projects.map(p => {
    const legacy = p as StoredProject & {
      folders?: {name: string; path: string}[];
      artifacts?: StoredProject['sources'];
      showing?: unknown;
      folderBranch?: unknown;
    };

    const {
      folders: _,
      artifacts: _a,
      showing: _s,
      folderBranch: _f,
      ...rest
    } = legacy;

    const worktrees = rest.worktrees?.map(w => {
      // Worktrees used to record how they were made, and a branch to send the project folder back to.
      const {origin: _o, ...kept} = w as StoredWorktree & {origin?: unknown};
      const repos = kept.repos.map(r => {
        const {returnBranch: _r, ...repo} = r as typeof r & {
          returnBranch?: unknown;
        };

        return repo;
      });

      return {...kept, repos};
    });

    let board = data.version < 5 ? migratePresetBoard(rest.board) : rest.board;

    if (data.version < 6) board = migrateBoardStagePrompts(board);

    return {
      ...rest,
      ...(board && {board}),
      ...(worktrees && {worktrees}),
      sources: migrateLegacySources(legacy) ?? rest.sources,
    };
  });

  // Threads used to be tied to a branch and moved between places after it; now they stay in their place.
  const threads = data.threads.map(t => {
    const {branch: _, ...rest} = t as StoredThreadMeta & {branch?: unknown};

    return rest;
  });

  return {...data, projects, threads, version: WORKSPACE_VERSION};
}

/** A thread as read from the file, with where it works filled in. */
export function threadFromDisk(t: StoredThreadMeta): ThreadMeta {
  return {
    ...t,
    worktreeId: t.worktreeId ?? null,
    placement: t.placement ?? 'local',
  };
}

/** A thread as written to the file: Local and this computer left out. */
export function threadToDisk({
  worktreeId,
  placement,
  ...rest
}: ThreadMeta): StoredThreadMeta {
  return {
    ...rest,
    ...(worktreeId && {worktreeId}),
    ...(placement === 'cloud' && {placement}),
  };
}
