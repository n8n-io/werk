import type {FeedbackDiagnosticReport} from '@n8n-werk/protocol/host-api/feedback';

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

/** Builds a metadata-only, anonymized diagnostic report with no prompts, paths, names, or secrets. */
export function collectDiagnosticReport(
  ctx: AppContext,
): FeedbackDiagnosticReport {
  const credentials = ctx.settings?.credentials ?? [];
  const models = ctx.settings?.models ?? [];
  const servers = ctx.mcp?.view?.().servers ?? [];
  const projects = ctx.store?.projects ?? [];
  const threads = ctx.store?.threads ?? [];

  return {
    generatedAt: new Date().toISOString(),
    appVersion: ctx.env.app?.version ?? null,
    electronVersion: ctx.env.app?.electron ?? null,
    nodeVersion: process.versions.node,
    platform: `${process.platform}-${process.arch}`,
    source: ctx.env.desktop ? 'desktop' : 'web',
    development: process.env.NODE_ENV === 'development',
    policy: ctx.settings?.policy ?? null,
    network: ctx.settings?.network ?? null,
    providers: credentials.map(c => ({
      providerId: c.providerId,
      adapter: c.adapter,
    })),
    modelsEnabledCount: models.length,
    mcpServers: servers.map(s => ({
      transport: s.config.command ? 'stdio' : 'http',
      state: s.state,
      toolCount: s.tools.length,
    })),
    projectsCount: projects.length,
    threadsCount: threads.length,
  };
}

export function feedbackHandlers(
  ctx: AppContext,
  env: Record<string, string | undefined> = process.env,
): Pick<Handlers, 'previewFeedbackReport' | 'submitFeedback'> {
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
    previewFeedbackReport: () => collectDiagnosticReport(ctx),

    submitFeedback: input => {
      const report = input.includeReport ? collectDiagnosticReport(ctx) : null;

      const envelope = buildFeedbackEnvelope({
        category: input.category,
        feedback: input.feedback,
        submissionId: input.submissionId,
        source: ctx.env.desktop ? 'desktop' : 'web',
        appVersion: ctx.env.app?.version ?? null,
        platform: `${process.platform}-${process.arch}`,
        development: process.env.NODE_ENV === 'development',
        report,
      });

      return delivery.submit(envelope);
    },
  };
}
