// Both observed failures start a line with an optional stray word, then
// the recipient and channel. Do not match a tool name or a script alone.
const TOOL_HEADER =
  /^ {0,3}(?:[\p{L}\p{M}\p{N}_]{1,32}[ \t]{1,4})?to=functions\.[\w.-]{1,64}(?::|[ \t]{1,4})commentary\s/u;

// A first word could be the stray token. Once the second word isn't
// starting a recipient, ordinary prose can stream without delay.
function ambiguous(line: string, fence: string) {
  if (fence) return line.length < 6 && fence.startsWith(line.trimStart());
  if (line.length > 162) return false; // Longest header, including a 32-code-point stray word.

  return (
    line.includes('to=') || /^ {0,3}\S{0,32}[ \t]{0,4}(?:t|to)?$/u.test(line)
  );
}

/** Hold only ambiguous line starts. Never interpret leaked text as a call. */
export class ToolTextGuard {
  private pending = '';
  private passing = false;
  private fence = '';
  leaked = false;

  push(delta: string): string {
    if (this.leaked) return '';
    if (this.passing && !delta.includes('\n')) return delta;
    const text = this.pending + delta;
    this.pending = '';
    let start = 0;

    for (const line of text.split(/(?<=\n)/)) {
      const complete = line.endsWith('\n');

      if (!this.passing) {
        const fence = /^ {0,3}(~~~|```)/.exec(line)?.[1];

        if (fence) {
          if (!this.fence) this.fence = fence;
          else if (this.fence === fence) this.fence = '';
        } else if (!this.fence && TOOL_HEADER.test(line)) {
          this.leaked = true;
          break;
        } else if (!complete && ambiguous(line, this.fence)) {
          this.pending = line;
          break;
        }
      }

      this.passing = !complete;
      start += line.length;
    }

    return text.slice(0, start);
  }

  finish(): string {
    // End of stream is a word boundary too. Don't emit the synthetic newline.
    return this.push('\n').slice(0, -1);
  }
}
