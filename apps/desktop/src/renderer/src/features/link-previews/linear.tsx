import type {LinearIssuePreview} from '@n8n-loop/protocol/host-api/link-preview';
import type {WorkflowStatusType} from '@n8n-loop/protocol/host-api/workflow-status';
import type {ReactElement} from 'react';

import type {LinkPreviewPresenter} from './preview-link';

/** A Linear issue's card: Linear's status ring and the team's own status name, then who has it, its priority and team. */
export const linearPresenter: LinkPreviewPresenter<LinearIssuePreview> = {
  app: 'Linear',
  status: issue =>
    issue.status && {
      icon: workflowRing(issue.status.type),
      label: issue.status.name,
    },
  details: issue => [
    issue.assignee ?? 'Unassigned',
    issue.priority && `${issue.priority} priority`,
    issue.team,
  ],
};

/** A Linear status as a ring, Linear style: its shape says the stage, so it reads without the colour. */
function workflowRing(type: WorkflowStatusType | undefined): ReactElement {
  const size = 13;

  switch (type) {
    case 'completed':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="6" fill="#5E6AD2" />
          <path
            d="M5.5 8.1L7.2 9.8L10.6 6.3"
            stroke="#fff"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'started':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="6" stroke="#F59E0B" strokeWidth="1.5" />
          <path d="M8 2a6 6 0 0 1 6 6H8V2Z" fill="#F59E0B" />
        </svg>
      );
    case 'canceled':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
          <circle
            cx="8"
            cy="8"
            r="6"
            stroke="currentColor"
            strokeWidth="1.4"
            className="text-muted-soft"
          />
          <path
            d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            className="text-muted-soft"
          />
        </svg>
      );
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none">
          <circle
            cx="8"
            cy="8"
            r="6"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeDasharray={type === 'backlog' ? '2.5 2.5' : undefined}
            className="text-muted-ink"
          />
        </svg>
      );
  }
}
