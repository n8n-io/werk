import {z} from 'zod';

/**
 * The fixed category behind a tracker's own status names ("In Review" is `started`). Every app maps into these five,
 * so a status draws the same icon wherever it shows.
 */
export const WorkflowStatusType = z.enum([
  'backlog',
  'unstarted',
  'started',
  'completed',
  'canceled',
]);
export type WorkflowStatusType = z.infer<typeof WorkflowStatusType>;
