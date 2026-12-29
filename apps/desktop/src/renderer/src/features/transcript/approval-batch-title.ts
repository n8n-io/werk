/** What every approval in a batch has in common, which its title names. */
interface BatchSubject {
  /** The MCP server all of them call, if it's the same one. */
  server?: string | null;
  /** The tool all of them call on that server, if it's the same one. */
  tool?: string | null;
  /** Whether all of them are shell commands. */
  commands: boolean;
}

/** The batch card's title. `waiting` counts only the approvals still to be answered, not the ones already settled. */
export function approvalBatchTitle(
  waiting: number,
  {server, tool, commands}: BatchSubject,
): string {
  const count = (noun: string) =>
    `${waiting} ${noun}${waiting === 1 ? '' : 's'}`;

  if (server && tool) return `${count(`${tool} call`)} from ${server}`;
  if (server) return `${count('action')} from ${server}`;

  return `${count(commands ? 'command' : 'approval')} waiting`;
}
