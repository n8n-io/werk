import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';

import {FindBar} from '@/features/find/find-bar';
import {applyAccessibility} from '@/lib/accessibility';
import {host} from '@/lib/host';
import {applyTheme} from '@/lib/theme';

import './styles/index.css';

/**
 * The find bar's own page, shown by main in a view over the window (see main/find.ts). It's kept out of the app's page
 * so Chromium's find never matches the query typed into it.
 */

document.body.dataset.platform = host.platform;
applyAccessibility();
// The find bar has a restricted IPC allowlist; theme changes propagate from the main window via localStorage.
applyTheme({syncHost: false});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <FindBar />
  </StrictMode>,
);
