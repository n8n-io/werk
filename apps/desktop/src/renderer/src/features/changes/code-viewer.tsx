import {useEffect, useRef} from 'react';

import {codeEditorOptions} from './code-theme';
import {EDITOR_OPTIONS} from './editor-options';
import {languageFor, monaco} from './monaco';
import {leaveTouchToPage} from './page-touch';

/** Past this the excerpt scrolls inside its card instead of stretching the transcript. */
const MAX_HEIGHT = 480;

/**
 * Part of a file, read-only, in the same Monaco setup as the Changes page's diffs: same theme, type, gutter and
 * wrapping. Line numbers start where the excerpt does. It grows with its content up to MAX_HEIGHT, then scrolls,
 * handing the wheel back to the page at either end.
 */
export function CodeViewer({
  path,
  code,
  startLine = 1,
  fill = false,
  scroll = true,
  highlight,
}: {
  path: string;
  code: string;
  startLine?: number;
  /** Fills its box and scrolls inside it, for a whole file in its own tab, instead of growing with its content. */
  fill?: boolean;
  /** Let a parent walkthrough own scrolling and grow to show all lines. */
  scroll?: boolean;
  /** Absolute file lines to highlight in a guided excerpt. */
  highlight?: {startLine: number; endLine: number};
}) {
  const host = useRef<HTMLDivElement>(null);
  const highlightStart = highlight?.startLine;
  const highlightEnd = highlight?.endLine;

  useEffect(() => {
    const model = monaco.editor.createModel(code, languageFor(path));
    const editor = monaco.editor.create(host.current!, {
      ...EDITOR_OPTIONS,
      ...codeEditorOptions(),
      model,
      lineNumbers: n => String(n + startLine - 1),
      // Numbers past 9999 need the extra column, as an excerpt deep in a long file can.
      lineNumbersMinChars: Math.max(
        4,
        String(startLine + model.getLineCount()).length + 1,
      ),
      scrollbar: {
        vertical: 'auto',
        horizontal: 'hidden',
        alwaysConsumeMouseWheel: false,
        handleMouseWheel: scroll,
      },
    });

    if (highlightStart !== undefined && highlightEnd !== undefined) {
      editor.createDecorationsCollection([
        {
          range: new monaco.Range(
            highlightStart - startLine + 1,
            1,
            highlightEnd - startLine + 1,
            1,
          ),
          options: {
            linesDecorationsClassName: 'code-guide-gutter',
          },
        },
      ]);
    }

    let touches: {dispose(): void} | undefined;

    const fit = () => {
      if (!host.current) return;
      const content = Math.max(editor.getContentHeight(), 20);
      const scrolls = scroll && content > MAX_HEIGHT;
      host.current.style.height = `${scrolls ? MAX_HEIGHT : content}px`;

      if (scrolls) {
        touches?.dispose();
        touches = undefined;
      } else touches ??= leaveTouchToPage(host.current);
    };

    if (fill) {
      const observer = new ResizeObserver(() => editor.layout());
      observer.observe(host.current!);

      return () => {
        observer.disconnect();
        editor.dispose();
        model.dispose();
      };
    }

    const sub = editor.onDidContentSizeChange(fit);
    fit();

    return () => {
      sub.dispose();
      touches?.dispose();
      editor.dispose();
      model.dispose();
    };
  }, [path, code, startLine, fill, scroll, highlightStart, highlightEnd]);

  return <div ref={host} className={fill ? 'size-full' : 'w-full'} />;
}
