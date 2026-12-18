import type {ModelMessage} from 'ai';

import {OUTPUT, PART, ROLE} from '../../shared/constants.ts';

/**
 * Deterministic coding working-state reducer.
 *
 * Scans tool calls and tool results in a conversation's message history and extracts exact,
 * lossless coding state without any LLM calls:
 * - Edited / created files (path, edit count, last tool)
 * - Read files (path, last offset/limit)
 * - Executed commands (command, last exit code, pass/fail status, short failure snippet)
 * - Latest active errors / failing checks
 *
 * Used alongside observational memory on compaction/resume so exact file paths, test commands,
 * and failing checks survive compression verbatim without relying on lossy Observer/Reflector prose.
 */

export interface LedgerFileEntry {
  path: string;
  action: 'read' | 'edited' | 'created';
  edits: number;
  reads: number;
  lastLineRange?: string;
}

export interface LedgerCommandEntry {
  command: string;
  exitCode?: number;
  ok: boolean;
  runs: number;
  errorSnippet?: string;
}

export interface CodingLedger {
  /** Files modified or created, most recently touched last. */
  modifiedFiles: LedgerFileEntry[];
  /** Files read (excluding those already in modifiedFiles), most recently read last. */
  readOnlyFiles: LedgerFileEntry[];
  /** Commands executed, deduplicated by normalized command string, most recent last. */
  commands: LedgerCommandEntry[];
  /** Commands whose most recent run failed. */
  failingCommands: LedgerCommandEntry[];
}

const MAX_MODIFIED_FILES = 30;
const MAX_READ_FILES = 20;
const MAX_COMMANDS = 15;
const MAX_CMD_CHARS = 180;
const MAX_ERROR_SNIPPET = 220;

const READ_TOOLS = new Set(['read_file', 'readFile', 'view_file']);
const WRITE_TOOLS = new Set(['write_file', 'writeFile', 'create_file']);
const EDIT_TOOLS = new Set([
  'edit_file',
  'editFile',
  'multi_edit',
  'multiEdit',
  'patch_file',
]);
const CMD_TOOLS = new Set(['run_command', 'runCommand', 'bash', 'shell']);

interface PendingCall {
  toolName: string;
  input: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function resultText(output: unknown): string {
  if (typeof output === 'string') return output;
  if (!output || typeof output !== 'object') return '';
  const obj = output as Record<string, unknown>;
  if (obj.type === OUTPUT.text && typeof obj.value === 'string')
    return obj.value;
  if (obj.type === OUTPUT.errorText && typeof obj.value === 'string')
    return obj.value;
  if (typeof obj.value === 'string') return obj.value;

  if (Array.isArray(obj.value)) {
    return obj.value
      .map(item =>
        item &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).text === 'string'
          ? ((item as Record<string, unknown>).text as string)
          : '',
      )
      .filter(Boolean)
      .join('\n');
  }

  return '';
}

function parseExitCode(text: string): number | undefined {
  const m = text.match(/\[exit code (\d+)\]/i) ?? text.match(/exited (\d+)/i);
  if (m?.[1]) return Number(m[1]);

  return undefined;
}

function extractFailureSnippet(text: string): string | undefined {
  const lines = text
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);

  const interesting =
    lines.find(l =>
      /\b(error|fail|failed|exception|ts\d{4}:|assertionerror)\b/i.test(l),
    ) ??
    lines.at(-2) ??
    lines.at(-1);

  if (!interesting) return undefined;

  return interesting.length > MAX_ERROR_SNIPPET
    ? `${interesting.slice(0, MAX_ERROR_SNIPPET)}…`
    : interesting;
}

function touchOrder<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
}

/**
 * Pure deterministic reduction of a conversation's `ModelMessage[]` history into a `CodingLedger`.
 * Safe to run on any prefix of `messages` (e.g. `messages.slice(0, resume.from)`).
 */
export function reduceCodingLedger(
  messages: readonly ModelMessage[],
): CodingLedger {
  const files = new Map<string, LedgerFileEntry>();
  const commands = new Map<string, LedgerCommandEntry>();
  const pending = new Map<string, PendingCall>();

  for (const msg of messages) {
    if (msg.role === ROLE.assistant && Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part.type !== PART.toolCall) continue;
        const input = asRecord(part.input);
        pending.set(part.toolCallId, {toolName: part.toolName, input});
      }

      continue;
    }

    if (msg.role !== ROLE.tool || !Array.isArray(msg.content)) continue;

    for (const part of msg.content) {
      if (part.type !== PART.toolResult) continue;
      const call = pending.get(part.toolCallId);
      if (!call) continue;
      pending.delete(part.toolCallId);

      const text = resultText(part.output);
      const isError =
        (part.output &&
          typeof part.output === 'object' &&
          'type' in part.output &&
          part.output.type === OUTPUT.errorText) ||
        text.startsWith('Error:');

      const {toolName, input} = call;

      if (
        READ_TOOLS.has(toolName) &&
        typeof input.path === 'string' &&
        !isError
      ) {
        const path = input.path;
        const prev = files.get(path);
        const offset =
          typeof input.offset === 'number' ? input.offset : undefined;
        const limit = typeof input.limit === 'number' ? input.limit : undefined;
        const range =
          offset !== undefined && limit !== undefined
            ? `L${offset}-${offset + limit - 1}`
            : offset !== undefined
              ? `L${offset}+`
              : prev?.lastLineRange;

        touchOrder(files, path, {
          path,
          action:
            prev?.action === 'edited' || prev?.action === 'created'
              ? prev.action
              : 'read',
          edits: prev?.edits ?? 0,
          reads: (prev?.reads ?? 0) + 1,
          ...(range ? {lastLineRange: range} : {}),
        });

        continue;
      }

      if (
        WRITE_TOOLS.has(toolName) &&
        typeof input.path === 'string' &&
        !isError
      ) {
        const path = input.path;
        const prev = files.get(path);
        touchOrder(files, path, {
          path,
          action: prev ? 'edited' : 'created',
          edits: (prev?.edits ?? 0) + 1,
          reads: prev?.reads ?? 0,
        });

        continue;
      }

      if (
        EDIT_TOOLS.has(toolName) &&
        typeof input.path === 'string' &&
        !isError
      ) {
        const path = input.path;
        const prev = files.get(path);
        touchOrder(files, path, {
          path,
          action: prev?.action === 'created' ? 'created' : 'edited',
          edits: (prev?.edits ?? 0) + 1,
          reads: prev?.reads ?? 0,
        });

        continue;
      }

      if (CMD_TOOLS.has(toolName) && typeof input.command === 'string') {
        const rawCmd = input.command.replace(/\s+/g, ' ').trim();
        if (!rawCmd) continue;
        const cmd =
          rawCmd.length > MAX_CMD_CHARS
            ? `${rawCmd.slice(0, MAX_CMD_CHARS)}…`
            : rawCmd;

        const exitCode = parseExitCode(text);
        const ok = !isError && (exitCode === undefined || exitCode === 0);
        const prev = commands.get(cmd);
        const errorSnippet = ok ? undefined : extractFailureSnippet(text);

        touchOrder(commands, cmd, {
          command: cmd,
          ...(exitCode !== undefined ? {exitCode} : {}),
          ok,
          runs: (prev?.runs ?? 0) + 1,
          ...(errorSnippet ? {errorSnippet} : {}),
        });
      }
    }
  }

  const allFiles = [...files.values()];
  const modifiedFiles = allFiles
    .filter(f => f.action === 'edited' || f.action === 'created')
    .slice(-MAX_MODIFIED_FILES);

  const readOnlyFiles = allFiles
    .filter(f => f.action === 'read')
    .slice(-MAX_READ_FILES);

  const allCommands = [...commands.values()].slice(-MAX_COMMANDS);
  const failingCommands = allCommands.filter(c => !c.ok);

  return {modifiedFiles, readOnlyFiles, commands: allCommands, failingCommands};
}

/**
 * Formats a `CodingLedger` as a compact, deterministic block suitable for injection into a
 * compacted/resumed context window. Returns `undefined` when there is no coding activity to report.
 */
export function renderCodingLedger(ledger: CodingLedger): string | undefined {
  const lines: string[] = [];

  if (ledger.modifiedFiles.length > 0) {
    lines.push('Modified files:');

    for (const f of ledger.modifiedFiles) {
      const tag = f.action === 'created' ? 'created' : `edited x${f.edits}`;
      lines.push(`- \`${f.path}\` (${tag})`);
    }
  }

  if (ledger.readOnlyFiles.length > 0) {
    const recentReads = ledger.readOnlyFiles.slice(-10);
    lines.push(
      `Recently read: ${recentReads
        .map(f =>
          f.lastLineRange
            ? `\`${f.path}\` (${f.lastLineRange})`
            : `\`${f.path}\``,
        )
        .join(', ')}`,
    );
  }

  if (ledger.commands.length > 0) {
    lines.push('Commands run:');

    for (const c of ledger.commands.slice(-8)) {
      const status = c.ok
        ? 'ok'
        : `FAIL${c.exitCode !== undefined ? ` (exit ${c.exitCode})` : ''}`;

      const detail = !c.ok && c.errorSnippet ? ` — ${c.errorSnippet}` : '';
      lines.push(`- \`${c.command}\` -> ${status}${detail}`);
    }
  }

  if (lines.length === 0) return undefined;

  return lines.join('\n');
}
