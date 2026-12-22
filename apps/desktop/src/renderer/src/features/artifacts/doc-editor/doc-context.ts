import {createContext} from 'react';

import type {MarkdownBase} from '@/components/file-paths';

/** Provides the open Markdown file's base directory so WorkspaceImageNode resolves relative paths. */
export const DocEditorContext = createContext<{markdownBase?: MarkdownBase}>(
  {},
);
