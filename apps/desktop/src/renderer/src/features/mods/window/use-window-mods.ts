import {useEffect} from 'react';

import {setAsked} from './app-side';
import {runWindowMods} from './loader';
import type {AskedQuestions} from './questions';

/** Runs mods' scripts in the window while `enabled`, and tells them what the agent asks. */
export function useWindowMods({
  enabled,
  thread,
  asked,
}: {
  enabled: boolean;
  thread: string | null | undefined;
  /** The questions waiting in the thread on screen; the same array while they stay the same. */
  asked: readonly AskedQuestions[];
}): void {
  useEffect(() => {
    setAsked(thread ?? '', asked);
  }, [thread, asked]);

  useEffect(() => (enabled ? runWindowMods() : undefined), [enabled]);
}
