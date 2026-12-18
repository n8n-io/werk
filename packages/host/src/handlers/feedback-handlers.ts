import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';
import {
  buildFeedbackEnvelope,
  createFeedbackDelivery,
  type FeedbackDelivery,
} from '../feedback/feedback-delivery';

function disabledFeedbackDelivery(message: string): FeedbackDelivery {
  return {
    configured: false,
    submit: async envelope => ({
      submissionId: envelope.submissionId,
      status: 'rejected',
      reason: 'invalid_configuration',
      message,
    }),
  };
}

export function feedbackHandlers(
  ctx: AppContext,
  env: Record<string, string | undefined> = process.env,
): Pick<Handlers, 'submitFeedback'> {
  let delivery: FeedbackDelivery;

  try {
    delivery = createFeedbackDelivery(env);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Invalid feedback configuration.';

    console.warn(
      `[feedback] Invalid feedback configuration; feedback disabled: ${message}`,
    );

    delivery = disabledFeedbackDelivery(message);
  }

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
