import type {SearchOptions} from '@n8n-werk/protocol/host-api/inputs';

/** Splits "*.ts, src/**" into globs: commas inside {a,b} or after a backslash belong to the glob. */
export function splitGlobs(list: string): string[] {
  const out: string[] = [];
  let cur = '';
  let depth = 0;

  for (let i = 0; i < list.length; i++) {
    const c = list.charAt(i);

    if (c === '\\' && i + 1 < list.length) cur += c + list[++i];
    else if (c === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else {
      if (c === '{') depth++;
      else if (c === '}') depth = Math.max(0, depth - 1);
      cur += c;
    }
  }

  out.push(cur);

  return out.map(g => g.trim()).filter(Boolean);
}

/**
 * ripgrep's arguments for a content search from cwd. Without `options` it's plain text, smart-case. The query goes
 * after -e so it can't be read as a flag. `!.git` comes last among the globs, since the last one that matches wins.
 * Pass `hidden: false` on gitless folders so dotfiles (like `.n8n-loop/...`) stay out of search results.
 */
export function ripgrepArgs(
  query: string,
  options?: SearchOptions,
  {hidden = true}: {hidden?: boolean} = {},
): string[] {
  const args = [
    '--line-number',
    '--no-heading',
    '--with-filename',
    '--color=never',
    '--max-columns=300',
    '--max-count=20',
    ...(hidden ? ['--hidden'] : []),
  ];

  if (!options) args.push('--fixed-strings', '--smart-case');
  else {
    args.push(options.caseSensitive ? '-s' : '-i');
    if (options.wholeWord) args.push('-w');
    if (!options.regex) args.push('-F');
    for (const g of splitGlobs(options.include)) args.push(`--glob=${g}`);
    for (const g of splitGlobs(options.exclude)) args.push(`--glob=!${g}`);
  }

  args.push('--glob=!.git', '-e', query, '.');

  return args;
}
