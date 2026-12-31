// A file's text, and where in it a line and column are. No DOM here, so Node tests it.

/** A line, from 1, and a column in it as drawn, from 0. */
export interface At {
  readonly line: number;
  readonly col: number;
}

/** How wide the editor draws a tab. It asks a file only for the width of its spaces. */
const TAB = 4;

const widthOf = (char: string, col: number) =>
  char === '\t' ? TAB - (col % TAB) : 1;

/** `text`, a line of a file, as the editor draws it: tabs as spaces. */
export function drawn(text: string): string {
  if (!text.includes('\t')) return text;
  let line = '';
  for (const char of text)
    line += char === '\t' ? ' '.repeat(widthOf(char, line.length)) : char;

  return line;
}

/** `at` as the cursor is drawn: `j` and `k` keep their column over shorter lines, where it is on the last character. */
export const columnIn = (at: At, line = ''): At => ({
  line: at.line,
  col: Math.min(at.col, Math.max(0, line.length - 1)),
});

export interface Places {
  /** The lines as drawn, the first at 0. */
  readonly lines: readonly string[];
  /** Where in the text `at` is; past the end of its line, on the line break. */
  offsetOf(at: At): number;
  placeOf(offset: number): At;
  /**
   * From the first of two places up to after the last, each the character the cursor is drawn on: past its line's end
   * that is the last one, and on an empty line the break.
   */
  rangeOf(from: At, to: At): [number, number];
  /** Where the last character before `offset` is. */
  placeBefore(offset: number): At;
}

export function placesIn(text: string): Places {
  const written = text.split('\n');
  const starts: number[] = [];
  let next = 0;

  for (const line of written) {
    starts.push(next);
    next += line.length + 1;
  }

  const places: Places = {
    lines: written.map(drawn),
    rangeOf(from, to) {
      const [first, last] = [from, to].map(at => {
        const offset = places.offsetOf(columnIn(at, places.lines[at.line - 1]));
        // An emoji takes two places of the text, and the cursor may be on the second.
        const second = (text.codePointAt(offset - 1) ?? 0) > 0xffff;

        return second ? offset - 1 : offset;
      }) as [number, number];

      const wide = (text.codePointAt(last) ?? 0) > 0xffff;

      return [first, last + (wide ? 2 : 1)];
    },
    placeBefore(offset) {
      const wide = (text.codePointAt(offset - 2) ?? 0) > 0xffff;

      return places.placeOf(offset - (wide ? 2 : 1));
    },
    offsetOf({line, col}) {
      const at = Math.min(Math.max(line, 1), written.length) - 1;
      const own = written[at] ?? '';
      let offset = 0;

      for (let to = 0; offset < own.length; offset++) {
        to += widthOf(own[offset] ?? '', to);
        if (to > col) break;
      }

      return (starts[at] ?? 0) + offset;
    },
    placeOf(offset) {
      const at = Math.max(
        0,
        starts.findLastIndex(start => start <= offset),
      );

      const before = (written[at] ?? '').slice(0, offset - (starts[at] ?? 0));

      return {line: at + 1, col: drawn(before).length};
    },
  };

  return places;
}
