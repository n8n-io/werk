// Bundled for a browser by file-view-browser.test.ts: a file's tab on a disk the test holds, in `window.disk`.
import {createElement, useState} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

import {
  getDraft,
  setDraft,
} from '../../src/renderer/src/features/artifacts/file-drafts';
import {FileView} from '../../src/renderer/src/features/artifacts/file-view';
import {installHost} from '../../src/renderer/src/lib/host';

const PATH = 'project/note.md';
let disk = null;

installHost({
  readFile: async () => {
    if (!disk) throw new Error('ENOENT: no such file');

    return disk;
  },
});

let read = () => {};

function Tab() {
  const [pulse, setPulse] = useState(0);
  read = () => setPulse(p => p + 1);

  return createElement(FileView, {
    tab: {id: 'tab', path: PATH, title: 'note.md'},
    jump: null,
    clearJump() {},
    at: null,
    version: 0,
    scope: 'thread',
    active: true,
    focused: false,
    pulse,
    askClose: false,
    onBack() {},
    onClose() {},
    onCancelClose() {},
  });
}

const settle = () => new Promise(resolve => setTimeout(resolve, 50));

export const put = async file => {
  disk = file && {folder: 'project', relative: 'note.md', ...file};
  flushSync(read);
  await settle();
};

export const type = async (base, text) => {
  flushSync(() => setDraft('thread', PATH, {base, text}));
  await settle();
};

export const draft = () => getDraft('thread', PATH) ?? null;

createRoot(document.body.appendChild(document.createElement('div'))).render(
  createElement(Tab),
);
