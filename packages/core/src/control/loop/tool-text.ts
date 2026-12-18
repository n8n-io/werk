// Both observed failures start a line with an optional stray word, then
// the recipient and channel. Do not match a tool name or a script alone.
const TOOL_HEADER =
  /^ {0,3}(?:[\p{L}\p{M}\p{N}_]{1,32}[ \t]{1,4})?to=functions\.[\w.-]{1,64}(?::|[ \t]{1,4})commentary(?=\s|$)/u;

// A superset of incomplete headers, including split surrogate pairs. Once a
// second word rules out the recipient, stream the rest of the line directly.
const POSSIBLE_START =
  /^ {0,3}(?:\S{0,32}|(?:\S{1,32}[ \t]{1,4})?(?:t|to|to=[^\n]*)?)$/u;

// Longest possible header, counting a supplementary letter as two UTF-16 units.
const MAX_HEADER =
  3 + 2 * 32 + 4 + 'to=functions.'.length + 64 + 4 + 'commentary'.length;

/** Hold only ambiguous line starts. Never interpret leaked text as a call. */
export class ToolTextGuard {
  private pending = '';
  private passing = false;
  private fence = '';
  leaked = false;

  push(delta: string): string {
    if (this.leaked) return '';
    const text = this.pending + delta;
    this.pending = '';
    let start = 0;

    while (start < text.length) {
      const end = text.indexOf('\n', start);

      if (!this.passing) {
        const line = text.slice(start, end === -1 ? undefined : end);
        const fence = /^ {0,3}(```|~~~)/.exec(line)?.[1];
        const header = !this.fence && TOOL_HEADER.exec(line);

        if (fence) {
          this.fence = this.fence === fence ? '' : this.fence || fence;
        } else if (header && (end !== -1 || header[0].length < line.length)) {
          this.leaked = true;
          break;
        } else if (
          end === -1 &&
          line.length <= MAX_HEADER &&
          POSSIBLE_START.test(line)
        ) {
          this.pending = line;
          break;
        }
      }

      this.passing = end === -1;
      start = end === -1 ? text.length : end + 1;
    }

    return text.slice(0, start);
  }

  finish(): string {
    this.passing = false;
    const tail = this.pending;
    this.pending = '';
    if (!this.fence && TOOL_HEADER.test(tail)) this.leaked = true;

    return this.leaked ? '' : tail;
  }
}
