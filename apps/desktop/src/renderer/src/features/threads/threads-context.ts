import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {createContext} from 'react';

/** The workspace's threads, live, for transcript cards that follow another thread (one this thread started). */
export const ThreadsContext = createContext<readonly ThreadSummary[]>([]);

/** The thread whose conversation is shown, for cards that ask how another thread treats this one's message. */
export const ShownThreadContext = createContext<string | null>(null);
