import {stageSummary} from '@n8n-werk/protocol/host-api/board';
import type {ModPromptRequest} from '@n8n-werk/protocol/host-api/mods';
import {ChevronRightIcon, HandIcon} from 'lucide-react';

import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {toolsText} from '@/features/board/flow-text';

/**
 * What a mod wants a workspace's flow to be, for the user to read before anything changes. Every stage is shown with what
 * it lets an agent do, and its instructions are there word for word: the mod's own summary may leave something out.
 */
export function ModFlowDialog({
  request: {modName, workspaceName, stages, replaces, changes},
  onCancel,
  onAgree,
}: {
  request: Extract<ModPromptRequest, {kind: 'flow'}>;
  onCancel: () => void;
  onAgree: () => void;
}) {
  const asks = stages.some(s => s.gate === 'you');

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        className="flex max-h-[min(80vh,720px)] flex-col gap-4 sm:max-w-[520px]"
        data-mod-prompt-kind="flow"
      >
        <DialogHeader>
          <p className="type-caption text-muted-ink">{modName}</p>
          <DialogTitle>
            {replaces
              ? `Change the flow in ${workspaceName}?`
              : `Set up a flow in ${workspaceName}?`}
          </DialogTitle>
          <DialogDescription className="text-pretty">
            New tasks go through these steps, in this order.
            {!asks && ' None of them asks for your approval.'}
            {replaces &&
              ' Tasks already under way keep their steps, but follow the new tool limits and checks.'}
          </DialogDescription>
        </DialogHeader>

        <div className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1">
          {changes.length > 0 && (
            <section
              aria-label="What changes"
              className="rounded-(--radius-card) border border-warning-ink/25 bg-warning-soft px-3.5 py-2.5"
            >
              <h3 className="type-small font-medium text-warning-ink">
                What changes
              </h3>
              <ul className="mt-1 list-disc pl-4 type-small text-ink">
                {changes.map(change => (
                  <li key={change} className="break-words whitespace-pre-wrap">
                    {change}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <ol className="flex flex-col gap-2">
            {stages.map((stage, i) => (
              <li
                key={stage.id}
                className="rounded-(--radius-card) border border-hairline bg-surface-card px-3.5 py-2.5"
              >
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 type-small font-medium break-words text-ink">
                    {i + 1}. {stage.name}
                  </span>
                  {stage.gate === 'you' && (
                    <span className="inline-flex shrink-0 items-center gap-1 self-center type-caption text-muted-ink">
                      <HandIcon size={11} />
                      Needs your approval
                    </span>
                  )}
                </div>
                <p className="mt-0.5 type-small break-words text-muted-ink">
                  {stageSummary(stage)}
                </p>
                <p className="mt-1 type-caption break-words text-muted-ink">
                  {stage.tools
                    ? toolsText(stage.tools)
                    : 'May use every app and tool.'}
                </p>
                {stage.checks?.length ? (
                  <div className="mt-1.5 type-caption text-muted-ink">
                    Runs on this computer:
                    {/* As they are, line breaks included: two commands mustn't pass for one. */}
                    {stage.checks.map((check, n) => (
                      <pre
                        key={n}
                        className="mt-1 rounded-md border border-hairline-soft bg-canvas px-2 py-1 font-mono break-words whitespace-pre-wrap text-ink"
                      >
                        {check}
                      </pre>
                    ))}
                  </div>
                ) : null}
                {stage.prompt.trim() && (
                  <details className="group mt-1.5">
                    <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-md type-caption text-muted-ink transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
                      <ChevronRightIcon className="size-3 transition-transform group-open:rotate-90" />
                      What the agent is told
                    </summary>
                    <p className="mt-1.5 type-caption break-words whitespace-pre-wrap text-ink">
                      {stage.prompt.trim()}
                    </p>
                  </details>
                )}
              </li>
            ))}
          </ol>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="button" size="sm" onClick={onAgree}>
            {replaces ? 'Change flow' : 'Set up flow'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
