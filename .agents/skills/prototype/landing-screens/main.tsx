import {createRoot} from 'react-dom/client';

import {App} from '@/app/app';

import '@/styles/index.css';
import {TooltipProvider} from '@/components/ui/tooltip';
import {applyTheme} from '@/lib/theme';

import {variant} from './mock';

if (variant === 'context') localStorage.setItem('rokura.contextPage', '1');

applyTheme();
createRoot(document.getElementById('root')!).render(
  <TooltipProvider>
    <App />
  </TooltipProvider>,
);

// Pages that open from a click rather than from saved state.
const click = (find: () => HTMLElement | null | undefined) => {
  const tick = setInterval(() => {
    const el = find();

    if (el) {
      clearInterval(tick);
      el.click();
    }
  }, 100);
};

const buttons = () => [...document.querySelectorAll<HTMLElement>('button')];
if (variant === 'chat')
  click(() => document.querySelector<HTMLElement>('.group\\/worked > summary'));
if (variant === 'usage')
  click(() => buttons().find(b => b.title.startsWith('Usage')));
if (variant === 'settings')
  click(() =>
    buttons().find(
      b => b.textContent?.trim() === 'Settings' || b.ariaLabel === 'Settings',
    ),
  );
