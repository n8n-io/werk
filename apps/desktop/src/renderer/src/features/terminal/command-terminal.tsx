import {FitAddon} from '@xterm/addon-fit';
import {Unicode11Addon} from '@xterm/addon-unicode11';
import {WebLinksAddon} from '@xterm/addon-web-links';
import {Terminal} from '@xterm/xterm';

import '@xterm/xterm/css/xterm.css';
import {cn} from 'cn';
import {Maximize2Icon} from 'lucide-react';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

import {useArtifacts} from '@/features/artifacts/context';
import {offerSelection} from '@/features/comments/offer';
import {type Edge, WithSplitMenu} from '@/features/panes';
import {
  increasedContrast,
  screenReaderEnabled,
  subscribeAccessibility,
} from '@/lib/accessibility';
import {describeQuote} from '@/lib/comments-message';
import {host as rokura} from '@/lib/host';
import {subscribeTerminalSettings} from '@/lib/terminal-settings';
import {subscribeTheme} from '@/lib/theme';

import {continueLive, type Live, liveAfter, statusOf} from './live-output';
import {createFileLinkProvider, openTerminalUrl} from './terminal-links';
import {terminalLook} from './xterm-style';

/** Taller output scrolls inside the terminal, showing its latest lines; shorter output is shown whole. */
const MAX_ROWS = 12;

const DIM = '\x1b[2m';
const RED = '\x1b[31m';
const GREEN = '\x1b[32m';
const CYAN = '\x1b[36m';
const BOLD = '\x1b[1m';
const RESET = '\x1b[0m';
const HIDE_CURSOR = '\x1b[?25l';

/** What the terminal shows: the prompt and command, what it printed, and how it ended once it has. */
function screen(
  command: string,
  cwd: string | undefined,
  output: string,
  running: boolean,
  failed: boolean | undefined,
): string {
  const prompt = `${cwd ? `${CYAN}${cwd}${RESET} ` : ''}${GREEN}$${RESET} `;
  // A multi-line command continues on "> " lines, as a shell echoes it.
  let text =
    prompt +
    BOLD +
    command.replace(/\n/g, `${RESET}\n${DIM}>${RESET} ${BOLD}`) +
    RESET;

  const match = running ? null : statusOf(output);
  const body = (match ? output.slice(0, match.index) : output).trimEnd();

  // A blank line sets the output apart from the command, which can run to several wrapped lines.
  if (body === '(no output)') text += `\n\n${DIM}(no output)${RESET}`;
  else if (body) text += `\n\n${body}`;

  if (match) {
    text += `\n\n${(failed ?? match.code === undefined) ? RED : DIM}[${match.label}]${RESET}`;
  }

  // No trailing newline: the hidden cursor stays on the last line, so the terminal's height ends there too.
  return text;
}

/** Where the terminal's selection is on screen, for the quote pill: its rows, and its columns when on one row. */
function selectionRect(t: Terminal, el: HTMLElement): DOMRect {
  const box = (el.querySelector('.xterm-screen') ?? el).getBoundingClientRect();
  const pos = t.getSelectionPosition();
  if (!pos) return box;
  const w = box.width / t.cols;
  const h = box.height / t.rows;
  const top = Math.max(0, pos.start.y - t.buffer.active.viewportY);
  const bottom = Math.min(t.rows, pos.end.y - t.buffer.active.viewportY + 1);
  const oneRow = pos.start.y === pos.end.y;
  const left = oneRow
    ? box.left + Math.min(pos.start.x, pos.end.x) * w
    : box.left;

  const right = oneRow
    ? box.left + Math.max(pos.start.x, pos.end.x) * w
    : box.right;

  return new DOMRect(
    left,
    box.top + top * h,
    right - left,
    Math.max(h, (bottom - top) * h),
  );
}

/** How much of what was written is compared with the new screen to tell it only grew. */
const SEAM = 512;

/**
 * Whether `next` is `written` with more after it. The screen only grows while a command runs, or starts over when its
 * earliest output is dropped, which changes the text everywhere; so comparing the end of what was written, and the
 * prompt at the start, tells the two apart without comparing up to 100K characters every frame.
 */
function grewFrom(next: string, written: string): boolean {
  if (next.length < written.length) return false;
  if (written.length <= 2 * SEAM) return next.startsWith(written);

  return (
    next.startsWith(written.slice(0, SEAM)) &&
    next.startsWith(written.slice(-SEAM), written.length - SEAM)
  );
}

/**
 * Sets the columns to the width it's shown at and the rows to the lines in use, up to MAX_ROWS, and keeps the latest
 * lines in view; `fill` takes the whole area instead. Returns how many lines are above the view, or null when it can't
 * measure yet.
 */
function fitToContent(
  t: Terminal,
  fit: FitAddon,
  fill: boolean,
): number | null {
  const dims = fit.proposeDimensions();
  if (!dims || !Number.isFinite(dims.cols) || dims.cols < 1) return null;

  if (fill) {
    if (dims.cols !== t.cols || dims.rows !== t.rows)
      t.resize(dims.cols, Math.max(1, dims.rows));

    return 0;
  }

  if (dims.cols !== t.cols) t.resize(dims.cols, t.rows);
  const buffer = t.buffer.active;
  let last = buffer.length - 1;
  while (last > 0 && !buffer.getLine(last)?.translateToString(true).trim())
    last--;
  const rows = Math.max(1, Math.min(MAX_ROWS, last + 1));
  if (rows !== t.rows) t.resize(t.cols, rows);
  t.scrollToBottom();

  return Math.max(0, last + 1 - rows);
}

/**
 * A run_command call in the transcript, in the same xterm as the Terminal tab: the command at a prompt, then its
 * output, with any colours it printed, and the exit status. View-only; it follows the output while the command runs.
 */
export function CommandTerminal({
  command,
  cwd,
  output,
  streamed,
  running,
  failed,
  fill = false,
  onOpenTab,
  onSplitTab,
  quoteItem,
}: {
  /** The tool call it shows in the transcript, so a quote of its output can scroll back to it. */
  quoteItem?: string;
  command: string;
  cwd?: string;
  output: string;
  /**
   * How many characters of output streamed in all while it runs, counting what was cut from the start of `output`. It
   * lets the terminal write only what's new even after the start was cut, keeping what it had in its own scrollback,
   * instead of starting the screen over.
   */
  streamed?: number;
  running: boolean;
  /** Whether the call failed, which colours the status; by default only a timeout counts, since the exit code is the command's own result. */
  failed?: boolean;
  /** Takes the whole area it's in, for the command's own tab, instead of at most MAX_ROWS in the transcript. */
  fill?: boolean;
  /** Opens the output full size in its own tab; absent hides Open in tab. */
  onOpenTab?: () => void;
  onSplitTab?: (edge: Edge) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const state = useRef<{
    t: Terminal;
    fit: FitAddon;
    written: string;
    /** What the last write showed while running, to continue from when only new output arrived; else null. */
    live: Live | null;
  } | null>(null);

  // Lines scrolled out above the view, for the note under the terminal.
  const [above, setAbove] = useState(0);
  const quoted = useRef({command, quoteItem});
  quoted.current = {command, quoteItem};
  const {openFile} = useArtifacts();
  const openFileRef = useRef(openFile);
  openFileRef.current = openFile;

  const refit = useCallback(
    (t: Terminal, fit: FitAddon) => {
      const n = fitToContent(t, fit, fill);
      if (n !== null) setAbove(n);
    },
    [fill],
  );

  const note =
    above > 0
      ? `${running ? 'Latest' : 'Last'} ${MAX_ROWS} lines · ${above} earlier above`
      : running && 'Live';

  const text = useMemo(
    () => screen(command, cwd, output, running, failed),
    [command, cwd, output, running, failed],
  );

  useEffect(() => {
    const el = host.current!;
    const look = terminalLook();
    const t = new Terminal({
      ...look,
      rows: MAX_ROWS,
      disableStdin: true,
      convertEol: true,
      cursorBlink: false,
      minimumContrastRatio: Math.max(
        increasedContrast() ? 7 : 1,
        look.minimumContrastRatio,
      ),
      screenReaderMode: screenReaderEnabled(),
      cursorInactiveStyle: 'none',
      scrollback: 5_000,
    });

    const fit = new FitAddon();
    t.loadAddon(fit);

    const unicode11 = new Unicode11Addon();
    t.loadAddon(unicode11);
    t.unicode.activeVersion = '11';

    const mac =
      rokura.platform === 'darwin' ||
      (rokura.platform === 'web' &&
        /Mac|iPhone|iPad|iPod/i.test(navigator.platform));

    const webLinks = new WebLinksAddon((event, uri) => {
      openTerminalUrl(event, uri, mac);
    });

    t.loadAddon(webLinks);

    t.open(el);

    const fileLinkDisposable = t.registerLinkProvider(
      createFileLinkProvider(t, mac, path => openFileRef.current?.(path)),
    );

    let disposed = false;

    const refreshFonts = () => {
      if (!disposed && t.rows > 0) t.refresh(0, t.rows - 1);
    };

    const fonts = document.fonts;

    if (fonts) {
      void fonts.ready.then(refreshFonts);
      fonts.addEventListener('loadingdone', refreshFonts);
    }

    const applyLook = () => {
      const next = terminalLook();
      const metricsChanged =
        t.options.fontFamily !== next.fontFamily ||
        t.options.fontSize !== next.fontSize ||
        t.options.lineHeight !== next.lineHeight;

      t.options.theme = next.theme;
      t.options.fontFamily = next.fontFamily;
      t.options.fontSize = next.fontSize;
      t.options.lineHeight = next.lineHeight;
      t.options.minimumContrastRatio = Math.max(
        increasedContrast() ? 7 : 1,
        next.minimumContrastRatio,
      );

      if (metricsChanged) refit(t, fit);
    };

    const offAccessibility = subscribeAccessibility(() => {
      applyLook();
      t.options.screenReaderMode = screenReaderEnabled();
    });

    const offTheme = subscribeTheme(applyLook);
    const offSettings = subscribeTerminalSettings(applyLook);

    // Columns first, so the output wraps once at the width it's shown at. Nothing is written yet, so nothing is above.
    fitToContent(t, fit, fill);
    // The page scrolls past the terminal unless there's output above or below to scroll to.
    t.attachCustomWheelEventHandler(e => {
      const {baseY, viewportY} = t.buffer.active;
      if (baseY === 0) return false;

      return e.deltaY < 0 ? viewportY > 0 : viewportY < baseY;
    });

    state.current = {t, fit, written: '', live: null};
    const observer = new ResizeObserver(() => refit(t, fit));
    observer.observe(el);

    // A selection made in the output is offered for quoting once the mouse comes up, wherever the drag ended.
    let selecting = false;
    const offSelection = t.onSelectionChange(() => {
      selecting = t.hasSelection();
    });

    const onUp = () => {
      if (!selecting) return;
      selecting = false;
      setTimeout(() => {
        const text = t.getSelection();
        if (!t.hasSelection() || !text.trim()) return;
        const {command: cmd, quoteItem: itemId} = quoted.current;
        const subject = cmd.split('\n')[0]!.trim();
        offerSelection({
          rect: () => selectionRect(t, el),
          text,
          source: {
            kind: 'tool',
            ...describeQuote({
              kind: 'tool',
              subject:
                subject.length > 60 ? `${subject.slice(0, 59)}…` : subject,
              what: 'output',
            }),
            quote: text.replace(/\n{3,}/g, '\n\n').trim(),
            // Drawn on a canvas, it can't be highlighted; the anchor only finds the row again.
            ...(itemId ? {anchor: {itemId, start: 0, text: ''}} : {}),
          },
          clear: () => t.clearSelection(),
        });
      });
    };

    document.addEventListener('mouseup', onUp);

    return () => {
      disposed = true;
      fonts?.removeEventListener('loadingdone', refreshFonts);
      fileLinkDisposable.dispose();
      document.removeEventListener('mouseup', onUp);
      offSelection.dispose();
      observer.disconnect();
      offAccessibility();
      offTheme();
      offSettings();
      t.dispose();
      state.current = null;
    };
  }, [fill, refit]);

  // While running the output only grows, so just the new part is written; anything else starts the screen over.
  useEffect(() => {
    const s = state.current;
    if (!s) return;
    const {t, fit} = s;
    const head = `${cwd ?? ''}\0${command}`;
    // Only new output arrived, though the start of `output` may have been cut since: the terminal keeps what it showed
    // in its own scrollback, so just the new part is written.
    const next = continueLive(s.live, head, output, streamed, running);

    if (next) {
      t.write(next.write, () => refit(t, fit));
      s.live = next.live;
      s.written = text;

      return;
    }

    if (grewFrom(text, s.written)) {
      t.write(
        (s.written ? '' : HIDE_CURSOR) + text.slice(s.written.length),
        () => refit(t, fit),
      );
    } else {
      t.reset();
      t.write(HIDE_CURSOR + text, () => refit(t, fit));
    }

    s.written = text;
    s.live = liveAfter(head, output, streamed, running);
    // `output`, `streamed`, `running`, `command` and `cwd` are read only alongside `text`, which changes with them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, refit]);

  return (
    <div
      className={cn(
        'overflow-hidden rounded-(--radius-card) border border-hairline bg-code-bg',
        fill && 'flex size-full flex-col',
      )}
    >
      {/* Padding goes around the terminal's element, not on it, so the fit measures only the space for text. */}
      <div className={cn('px-3.5 py-3', fill && 'min-h-0 flex-1')}>
        <div
          ref={host}
          className={fill ? 'size-full' : undefined}
          // Its selection is offered for quoting (features/comments), not read from the page.
          data-quote-offer
          data-quote-terminal
        />
      </div>
      {!fill && (above > 0 || onOpenTab) && (
        <div className="flex items-center gap-2 border-t border-hairline px-3.5 py-1 type-caption text-muted-soft">
          <span className="min-w-0 flex-1 truncate">{note}</span>
          {onOpenTab && (
            <WithSplitMenu
              openLabel="Open in tab"
              onOpen={onOpenTab}
              onSplit={onSplitTab}
            >
              <button
                type="button"
                onClick={onOpenTab}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-(--radius-sm) px-1.5 py-0.5 text-muted-ink transition-colors hover:bg-surface-strong hover:text-ink"
              >
                <Maximize2Icon size={11} />
                Open in tab
              </button>
            </WithSplitMenu>
          )}
        </div>
      )}
    </div>
  );
}
