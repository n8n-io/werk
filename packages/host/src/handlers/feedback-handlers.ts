import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';
import {
  buildFeedbackEnvelope,
  createFeedbackDelivery,
} from '../feedback/feedback-delivery';

export function feedbackHandlers(
  ctx: AppContext,
): Pick<Handlers, 'submitFeedback'> {
  const delivery = createFeedbackDelivery();

  return {
    submitFeedback: input => {
      const envelope = buildFeedbackEnvelope({
        category: input.category,
        feedback: input.feedback,
        submissionId: input.submissionId,
        source: ctx.env.desktop ? 'desktop' : 'web',
        appVersion: ctx.env.app?.version ?? null,
        electronVersion: ctx.env.app?.electron ?? null,
        platform: `${process.platform}-${process.arch}`,
        development: process.env.NODE_ENV === 'development',
      });

      return delivery.submit(envelope);
    },
  };
}
