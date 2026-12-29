import type {PlainThreadPreview} from '@n8n-werk/protocol/host-api/link-preview';

import type {LinkPreviewPresenter} from './preview-link';

export const plainPresenter: LinkPreviewPresenter<PlainThreadPreview> = {
  app: 'Plain',
  status: thread =>
    thread.status && {
      icon: (
        <span
          className={
            thread.status.type === 'completed'
              ? 'inline-block size-2 rounded-full bg-success-ink'
              : thread.status.type === 'backlog'
                ? 'inline-block size-2 rounded-full bg-muted-soft'
                : 'inline-block size-2 rounded-full bg-warning-ink'
          }
        />
      ),
      label: thread.status.name,
    },
  details: thread => [
    thread.customer,
    thread.company,
    thread.priority && `${thread.priority} priority`,
  ],
};
