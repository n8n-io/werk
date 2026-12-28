import {
  EDIT_FILE,
  LIST_FILES,
  MULTI_EDIT,
  READ_FILE,
  RUN_COMMAND,
  SEARCH,
  WRITE_FILE,
} from '../../../shared/tool-names.ts';
import type {Tool} from './define-tool.ts';
import {editFile} from './edit-file.ts';
import {listFiles} from './list-files.ts';
import {multiEdit} from './multi-edit.ts';
import {readFile} from './read-file.ts';
import {runCommand} from './run-command.ts';
import {search} from './search.ts';
import {writeFile} from './write-file.ts';

/** The names of the underlying file/command tools invoked by `run_script`. */
export type ToolName =
  | typeof READ_FILE
  | typeof LIST_FILES
  | typeof SEARCH
  | typeof EDIT_FILE
  | typeof MULTI_EDIT
  | typeof WRITE_FILE
  | typeof RUN_COMMAND;

/** The underlying file/command tools invoked by `run_script`, keyed by name. */
export const tools: Readonly<Record<ToolName, Tool>> = {
  [READ_FILE]: readFile,
  [LIST_FILES]: listFiles,
  [SEARCH]: search,
  [EDIT_FILE]: editFile,
  [MULTI_EDIT]: multiEdit,
  [WRITE_FILE]: writeFile,
  [RUN_COMMAND]: runCommand,
};

/** The read-only subset the harness can also offer directly to the model. */
export const nativeReadTools: Readonly<Tools> = {
  [READ_FILE]: tools[READ_FILE],
  [SEARCH]: tools[SEARCH],
  [LIST_FILES]: tools[LIST_FILES],
};

/** Tools by the name the model sees. */
export type Tools = Record<string, Tool>;

/**
 * The underlying file/command tools as a tool set, for looking up by any name.
 *
 * @alias
 */
export const builtinTools: Tools = tools;
