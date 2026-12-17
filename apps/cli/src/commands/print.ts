import {randomUUID} from 'node:crypto';

import type {HostClient} from '@n8n-loop/host';
import type {UsageRecord} from '@n8n-loop/protocol';
import type {ThreadSpend} from '@n8n-loop/protocol/host-api/types';

import type {CliOptions} from '../args.ts';
import {unattendedAnswer} from '../host/cards.ts';
import {ensureProject} from '../host/project.ts';
import {modelForRun} from '../host/run-model.ts';
import {cancelTurn, followTurn} from '../host/turn.ts';
import {type CliResult, createOutputWriter} from '../output.ts';
import {writeArtifacts} from '../run-artifacts.ts';

export interface PrintIo {
  env: NodeJS.ProcessEnv;
  stdout: (chunk: string) => void;
  stderr: (chunk: string) => void;
  signal?: AbortSignal;
}

/**
 * `loop -p`: one unattended turn in a new thread of the folder's project, through the host. Cards are answered by the
 * run's policy (`--policy`, else the app's), and the thread is told nobody is there to ask.
 */
export async function runPrint(
  client: HostClient,
  options: CliOptions,
  prompt: string,
  io: PrintIo,
): Promise<CliResult> {
  const project = await ensureProject(client, options.cwd, {
    memoryOff: options.ephemeral,
  });

  const model = await modelForRun(client, {...options, env: io.env});
  const policy = options.policy ?? (await client.invoke('getSettings')).policy;
  const writer = createOutputWriter(options.output, io.stdout, io.stderr);
  const threadId = randomUUID();
  const startedAt = Date.now();
  let text = '';
  let resolvedModel = model ?? null;
  let latestSpend: ThreadSpend | undefined;
  const calls: UsageRecord[] = [];
  const unsubscribe = client.on('threadSpendChanged', spend => {
    if (spend.threadId !== threadId) return;
    latestSpend = spend;
    if (spend.call) calls.push(spend.call);
  });

  const turn = followTurn(client, threadId, {
    onEvent(event) {
      if (event.type === 'turn.started' && event.runtime)
        resolvedModel = event.runtime.model.id;
      if (event.type === 'tool.started') text = '';
      if (event.type === 'assistant.delta') text += event.text;
      writer.onEvent(event);
    },
    answer: card => unattendedAnswer(policy, card.action),
  });

  const stop = () => cancelTurn(client, threadId);

  try {
    await client.invoke('startThread', {
      projectId: project.id,
      id: threadId,
      text: prompt,
      attachments: [],
      ...(model && {model}),
      ...(options.effort && {effort: options.effort}),
      ...(options.policy && {policy: options.policy}),
      ...(options.contextLimit && {contextLimit: options.contextLimit}),
      unattended: true,
      // Older hosts reject unknown start options before spending on a run they cannot export.
      ...(options.oneShot
        ? {autoTitle: false, observeOnFinish: false}
        : (options.exportSession || options.usageFile) && {autoTitle: true}),
      ...(options.maxSteps && {maxSteps: options.maxSteps}),
    });

    if (io.signal?.aborted) stop();
    else io.signal?.addEventListener('abort', stop, {once: true});

    const finished = await turn.done;
    const rounds = finished.toolRounds;
    const recorded = calls.slice();
    const spend = latestSpend;
    const {artifacts, errors} = await writeArtifacts(
      client,
      threadId,
      options,
      recorded,
    );

    const costUnknown =
      !spend || spend.calls === 0 || spend.unpriced > 0 || spend.unreported > 0;

    const result: CliResult = {
      sessionId: threadId,
      model: resolvedModel,
      artifacts,
      status:
        errors.length && finished.status === 'completed'
          ? 'failed'
          : finished.status,
      text,
      usage: {
        ...(spend
          ? spend.usage
          : {
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              ...(finished.usage ?? {inputTokens: 0, outputTokens: 0}),
            }),
        calls: spend?.calls ?? 0,
        ...(rounds && {
          batching: {
            batchedRounds: rounds.filter(r => r.requested > 1).length,
            parallelGroups: rounds.flatMap(r => r.groups).filter(n => n > 1)
              .length,
            parallelScripts: rounds
              .flatMap(r => r.scripts ?? [])
              .filter(s => s.peak > 1).length,
            rounds,
          },
        }),
        costUnknown,
        costEstimated: spend?.estimated ?? false,
        knownCostUsd: spend?.cost ?? 0,
        costUsd: costUnknown ? null : spend.cost,
      },
      durationMs: finished.durationMs ?? Date.now() - startedAt,
      error: [finished.error, ...errors].filter(Boolean).join('; ') || null,
    };

    writer.finish(result);

    return result;
  } finally {
    unsubscribe();
    turn.stop();
    io.signal?.removeEventListener('abort', stop);
  }
}
