const SAFE_SHELL_TOKEN = /^[\w@%+=:,./-]+$/;

/** Quotes a single argv element for POSIX shells, leaving safe barewords unquoted. */
export function shellQuoteArg(arg: string): string {
  if (arg.length > 0 && SAFE_SHELL_TOKEN.test(arg)) return arg;

  return `'${arg.replace(/'/g, "'\\''")}'`;
}

/** Converts a `sh()` command string or argv array into a shell command string. */
export function normalizeShellCommand(
  command: string | readonly string[],
): string {
  if (typeof command === 'string') return command;

  if (!Array.isArray(command) || command.length === 0) {
    throw new Error(
      'sh() expects a command string or a non-empty string[] argv.',
    );
  }

  return command
    .map((arg, index) => {
      if (typeof arg !== 'string') {
        throw new TypeError(`sh() argv[${index}] must be a string.`);
      }

      return shellQuoteArg(arg);
    })
    .join(' ');
}

/** Strips the trailing `[exit code N]` / `[timed out]` / `[stopped]` footer and hint lines added by `run_command`. */
export function stripCommandFooter(raw: string): string {
  const stripped = raw.replace(
    /\n\n\[(?:exit code -?\d+|timed out|stopped)\](?:\n\[(?:The sandbox|Next time,)[^\]]*\])*\s*$/,
    '',
  );

  return stripped === '(no output)' ? '' : stripped;
}
