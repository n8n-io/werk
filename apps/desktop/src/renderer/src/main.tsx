import {TelemetryProvider} from '@n8n-werk/telemetry/react';
import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';

import {Toaster} from '@/components/ui/sonner';
import {TooltipProvider} from '@/components/ui/tooltip';
import {dropDrafts, restoreDrafts} from '@/features/artifacts/file-drafts';
import {watchGoneThreads} from '@/features/artifacts/orphan-drafts';
import {applyAccessibility} from '@/lib/accessibility';
import {host, local, onThreadDeleted} from '@/lib/host';
import {applyIconTheme} from '@/lib/icon-theme';
import {localStore} from '@/lib/local-store';
import {showNotice} from '@/lib/notify';
import {showScrollbarsWhileScrolling} from '@/lib/scrollbars';
import {telemetry, TelemetrySync} from '@/lib/telemetry';
import {loadTerminalDefaults} from '@/lib/terminal-defaults';
import {applyTheme} from '@/lib/theme';
import {installTitleBarOverlaySync} from '@/lib/titlebar-overlay';
import {loadViewState} from '@/lib/view-state';

import {App} from './app/app';
import {AppErrorBoundary, StartupError} from './app/app-error-boundary';

import './styles/index.css';

document.body.dataset.platform = host.platform;

const syncVisibility = () => {
  document.documentElement.toggleAttribute(
    'data-window-hidden',
    document.hidden,
  );
};

syncVisibility();
document.addEventListener('visibilitychange', syncVisibility);
// macOS hides the traffic lights in full screen, so the bar drops the space it keeps for them.
local()?.onFullscreenChanged(on => {
  document.body.toggleAttribute('data-fullscreen', on);
});

// Escape pressed in a PDF's frame, which keeps its keys: replay it on the frame's element, so whatever shows the PDF
// (a dialog, a file tab) handles it as if the key had reached the app.
local()?.onFrameEscape(() => {
  (document.activeElement ?? document.body).dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    }),
  );
});

applyAccessibility();
applyTheme();
installTitleBarOverlaySync();
applyIconTheme();
showScrollbarsWhileScrolling();
// Pre-warm local terminal appearance in the background so the first terminal tab opens immediately.
void loadTerminalDefaults();

// The first start with the local server copies every thread into its database before the host answers; say so
// rather than show a blank window.
const root = document.getElementById('root')!;

if ((window.n8nWerk ?? window.n8nLoop)?.movingData) {
  root.innerHTML =
    '<div style="height:100vh;display:grid;place-items:center;font:13px system-ui;color:GrayText;background:Canvas;color-scheme:light dark;-webkit-app-region:drag">Moving your data into the new storage. This takes a few seconds, once.</div>';
}

// Unsaved file edits from before a reload or restart, read before the tabs that show them render. Only in the desktop
// app, whose profile is one person's and has one window: a browser's storage outlives signing out, and its tabs share it.
try {
  const unreadable = await restoreDrafts(
    local() ? localStore('n8n-werk-file-drafts') : undefined,
    path =>
      showNotice({
        tone: 'error',
        title: "Unsaved edits won't survive a reload",
        lines: [`Save ${path} to keep them.`],
      }),
  );

  if (unreadable.length > 0)
    showNotice({
      tone: 'error',
      title: "Some unsaved edits couldn't be read",
      lines: unreadable,
      sticky: true,
    });
} catch (err) {
  console.error("Couldn't restore unsaved file edits:", err);
  telemetry.captureError(err, {error_source: 'startup', handled: true});

  showNotice({
    tone: 'error',
    title: "Unsaved file edits couldn't be restored",
    lines: ['They are still on this computer. Reload the window to try again.'],
    sticky: true,
  });
}

onThreadDeleted(dropDrafts);

let startupError: Error | null = null;

try {
  // Drafts and where each place was left come from the host, and the app reads them as it renders.
  await loadViewState();
} catch (err) {
  console.error("Couldn't connect to host on startup:", err);
  telemetry.captureError(err, {error_source: 'startup', handled: true});
  startupError = err instanceof Error ? err : new Error(String(err));
}

// Edits of threads that went some other way than by deleting them from this window: a first message taken back moves
// them to the new thread's page, and a thread deleted elsewhere takes them with it. They're only dropped on the desktop:
// in a browser the edits outlive a sign-in, and the next account's host doesn't have the last one's threads.
watchGoneThreads(host, {drop: !!local()});

root.replaceChildren();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TelemetryProvider client={telemetry}>
      {startupError ? (
        <StartupError error={startupError} />
      ) : (
        <AppErrorBoundary>
          <TelemetrySync />
          <TooltipProvider>
            <App />
            <Toaster />
          </TooltipProvider>
        </AppErrorBoundary>
      )}
    </TelemetryProvider>
  </StrictMode>,
);
