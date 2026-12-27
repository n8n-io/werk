import type {Bot} from '@n8n-werk/protocol/host-api/bots';
import type {Workspace, ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {createContext, useContext, useEffect, useState} from 'react';

import {host} from '@/lib/host';

/** A connected app (MCP server), by the name the agent knows it by. */
export interface MentionApp {
  name: string;
  icon?: string;
}

/** Everything a mention can name, and how to draw it: the bots' faces, the projects' icons, the apps' logos. */
export interface MentionDirectory {
  bots: readonly Bot[];
  projects: readonly Workspace[];
  threads: readonly ThreadSummary[];
  apps: readonly MentionApp[];
}

export const EMPTY_DIRECTORY: MentionDirectory = {
  bots: [],
  projects: [],
  threads: [],
  apps: [],
};

/** Read by the chips in sent messages, which only have the mention's text to go on. */
export const MentionDirectoryContext =
  createContext<MentionDirectory>(EMPTY_DIRECTORY);

export const useMentionDirectory = () => useContext(MentionDirectoryContext);

/** The connected apps the agent can use now: servers that aren't turned off, in the settings' order. */
export function useMentionApps(): MentionApp[] {
  const [apps, setApps] = useState<MentionApp[]>([]);

  useEffect(() => {
    let live = true;
    const refresh = () =>
      void host
        .mcp({type: 'mcp.list'})
        .then(view => {
          if (!live) return;
          setApps(
            view.servers
              .filter(s => s.state !== 'disabled')
              .map(s => ({name: s.name, icon: s.icon})),
          );
        })
        .catch(() => {});

    refresh();
    const off = host.onMcpChanged(refresh);

    return () => {
      live = false;
      off();
    };
  }, []);

  return apps;
}
