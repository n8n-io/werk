// Bundled for a browser by palette-browser.test.ts: the palette over a host whose threads the test holds, in `threads`.
import {createElement, createRef} from 'react';
import {flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';

import {CommandPalette} from '../../src/renderer/src/features/command-palette/command-palette';

export const threads = new Set(['Thread one', 'Thread two']);
const ref = createRef();

const commands = () => [{id: 'other', group: 'App', label: 'Other', run() {}}];

const search = async query =>
  [...threads]
    .filter(label => label.toLowerCase().includes(query))
    .map(label => ({id: label, group: 'Threads', label, run() {}}));

createRoot(document.body.appendChild(document.createElement('div'))).render(
  createElement(CommandPalette, {ref, commands, search}),
);

export const openOwn = query => flushSync(() => ref.current.openOwn(query));
export const close = () => flushSync(() => ref.current.close());
