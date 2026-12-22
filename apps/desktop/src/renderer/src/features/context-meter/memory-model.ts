import {memoryMarks, type Observation, type Resume} from '@n8n-werk/protocol';
import type {ContextMessage} from '@n8n-werk/protocol/host-api/types';

import type {Turn} from './use-thread-context';

/** Observational memory as it applied to the conversation the model saw in one turn. */
export interface TurnMemory {
  /** The observations the model got in place of the earlier messages, if the turn ran on them. */
  view?: MemoryView;
  /** The observation the Observer wrote after this turn, if it ran. */
  observed?: Observation;
  /** The log's size before that, in tokens; 0 when it was the first. */
  previousTokens: number;
}

interface MemoryView {
  resume: Resume;
  observation: Observation;
  /** Whether this turn is the one that switched to the observations, rather than continuing on them. */
  startedHere: boolean;
}

/**
 * What the memory did around `turn`: whether the model saw observations instead of the earlier messages (the newest
 * resume point at or before the turn), and whether the Observer ran after it (an observation on the turn's last
 * message). `end` is where the turn's messages end.
 */
export function turnMemory(
  messages: readonly ContextMessage[],
  turn: Turn,
  end: number,
): TurnMemory {
  const memory: TurnMemory = {previousTokens: 0};

  for (let i = turn.user; i >= 0; i--) {
    const {resume} = memoryMarks(messages[i]);
    if (!resume) continue;
    const {observation} = memoryMarks(messages[resume.observation]);
    if (observation)
      memory.view = {resume, observation, startedHere: i === turn.user};
    break;
  }

  const observed = memoryMarks(messages[end - 1]).observation;
  if (!observed) return memory;
  memory.observed = observed;

  for (let i = end - 2; i >= 0; i--) {
    const earlier = memoryMarks(messages[i]).observation;
    if (!earlier) continue;
    memory.previousTokens = earlier.tokens;
    break;
  }

  return memory;
}
