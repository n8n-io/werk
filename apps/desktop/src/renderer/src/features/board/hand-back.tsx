import type {BoardStage} from '@n8n-werk/protocol/host-api/board';
import type {FlowCardState} from '@n8n-werk/protocol/host-api/flows';
import {useState} from 'react';

import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Textarea} from '@/components/ui/textarea';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';

/** The user is done with a task they took over: where it goes on, and what the agent should know. */
export function HandBackDialog({
  flow,
  stageId,
  stages,
  onClose,
}: {
  flow: FlowCardState;
  stageId: string;
  stages: readonly Pick<BoardStage, 'id' | 'name' | 'gate'>[];
  onClose: () => void;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const at = stages.findIndex(s => s.id === stageId);
  const stage = stages[at]?.name ?? stageId;
  const next = at < 0 ? undefined : stages[at + 1];
  // Going on skips the approval, so the button people press first brings the final text back to them.
  const gated = stages[at]?.gate === 'you';

  async function handBack(toStageId: string | null) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const {itemId, revision} = flow;

    try {
      await host.handBackFlowItem({
        itemId,
        expectedRevision: revision,
        toStageId,
        ...(note.trim() && {reason: note.trim()}),
        // Named after what they saw and chose, so trying again after a lost answer gets that answer.
        commandId: `${itemId}:${revision}:hand-back:${toStageId ?? 'done'}`,
      });

      onClose();
    } catch (err) {
      setError(ipcErrorMessage(err));
      setBusy(false);
    }
  }

  const goOn = next && (
    <Button
      type="button"
      variant={gated ? 'outline' : 'default'}
      disabled={busy}
      onClick={() => void handBack(next.id)}
    >
      Go on to {next.name}
    </Button>
  );

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Hand it back</DialogTitle>
          <DialogDescription>
            {gated && next
              ? `Finish ${stage} brings the result back for your approval. Going on to ${next.name} skips that.`
              : 'The agent goes on from what you did, in this same thread.'}
          </DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-[12px] text-danger">
            {error}
          </p>
        )}
        <Textarea
          aria-label="What the agent should know"
          value={note}
          onChange={e => setNote(e.target.value)}
          rows={3}
          placeholder="What you did, or what's left (optional)"
          className="text-[12.5px]"
        />
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => void handBack(null)}
          >
            It’s all done
          </Button>
          {gated && goOn}
          <Button
            type="button"
            variant={next && !gated ? 'outline' : 'default'}
            disabled={busy}
            onClick={() => void handBack(stageId)}
          >
            Finish {stage}
          </Button>
          {!gated && goOn}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
