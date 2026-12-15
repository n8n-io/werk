import type {FusionRequest} from '@n8n-loop/protocol';

export interface PendingAttachment {
  key: string;
  file: File;
  /** A data URL for images, once read. */
  preview?: string;
}

/** A refused or stopped message to put back in the composer. */
export interface Restored {
  text: string;
  files: PendingAttachment[];
  fusion?: FusionRequest;
}

export function sentDraft(
  text: string,
  files: PendingAttachment[],
  fusion?: FusionRequest,
): Restored {
  return {text, files, fusion};
}

/** Queued turns may not be the last send. Only the local files need matching; the event owns the panel. */
export function withdrawnDraft(
  start: Pick<Restored, 'text' | 'fusion'>,
  sent: Restored | null,
  remainingTurns: number,
) {
  const files = sent?.text === start.text ? sent.files : [];

  return {
    message: sentDraft(start.text, files, start.fusion),
    waitForBlank: remainingTurns === 0,
  };
}
