/**
 * What voice's model is told about the agents' own tools, by name. It is short because a request waits while the model
 * reads it, and lives with the contract so the host's tests can hold it to the tools' real schemas.
 */
export const VOICE_APP_TOOL_GUIDE: readonly string[] = [
  "  werk_threads: {action:'schedule', prompt, schedule} has this thread itself asked prompt at those times (schedule as for bots, or {kind:'once', inMinutes}); {action:'schedules'} lists them with ids; {action:'unschedule', schedule_id}; {action:'start', title, prompt, branch} starts a thread in a new worktree on that branch",
  "  werk_mcp, the connected apps: {action:'list'}, {action:'status'|'enable'|'disable'|'sign_in'|'remove', name}, {action:'search_catalog', query} then {action:'add', from_catalog: id}",
  "  werk_workspace: {action:'show'}, {action:'update', name?, add_dirs?, remove_dirs?, memory?}, {action:'create', name, dirs}, {action:'move', to} moves this thread",
  "  werk_worktree: {action:'show'}, {action:'create', branch, from?}, {action:'switch', to}, for where this thread works",
  "  werk_settings: {action:'set_context_limit', context_limit: tokens or null}, {action:'set_effort', effort}, {action:'catalog', provider} then {action:'add_model', model, provider}, {action:'remove_model', model}",
];
