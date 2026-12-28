import type {BoardStage, ProjectBoard} from '@n8n-werk/protocol/host-api/board';
import type {BotFace, BotShape} from '@n8n-werk/protocol/host-api/bots';
import type {AppSettings} from '@n8n-werk/protocol/host-api/types';

/** Who does a step's work, as the flow view shows it. */
export interface StepWorker {
  name: string;
  /** Its model and effort. */
  detail: string;
  /** Its face, when a bot does the step. */
  face?: BotFace;
  shape?: BotShape;
  /** What it's been given beyond the basics, e.g. apps and skills. */
  tools: string[];
}

/** Today one agent does every step of a task, in the task's own thread. */
export function workerFor(
  _stage: BoardStage,
  board: ProjectBoard | null | undefined,
  settings: Pick<AppSettings, 'models' | 'defaultModelId'> | null | undefined,
): StepWorker {
  const id = board?.model ?? settings?.defaultModelId;
  const model = settings?.models.find(m => m.id === id);

  return {
    name: 'The task’s agent',
    detail: [model?.name, board?.effort].filter(Boolean).join(' · '),
    tools: [],
  };
}
