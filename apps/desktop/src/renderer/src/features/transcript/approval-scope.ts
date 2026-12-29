import {createContext} from 'react';

/** The board stage "Always allow" is saved for, by name, in a thread that's on the board; undefined anywhere else. */
export const ApprovalScopeContext = createContext<string | undefined>(
  undefined,
);
