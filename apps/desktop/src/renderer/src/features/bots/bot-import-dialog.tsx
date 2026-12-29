import {parseBotShare} from '@n8n-werk/protocol/host-api/bot-share';
import type {BotInput} from '@n8n-werk/protocol/host-api/bots';
import {AlertCircleIcon, UploadIcon} from 'lucide-react';
import {type ChangeEvent, useRef, useState} from 'react';

import {Alert, AlertDescription, AlertTitle} from '@/components/ui/alert';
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

/** Imports a shared bot from a `.json` file or pasted JSON, handing the parsed draft to the review form. */
export function BotImportDialog({
  open,
  onOpenChange,
  onImport,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onImport: (bot: BotInput, warnings: string[]) => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const close = () => {
    setText('');
    setError(null);
    onOpenChange(false);
  };

  const submit = (raw: string) => {
    const result = parseBotShare(raw);

    if (!result.ok) {
      setError(result.error);

      return;
    }

    close();
    onImport(result.bot, result.warnings);
  };

  const onFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const content = await file.text();
      setText(content);
      setError(null);
      submit(content);
    } catch {
      setError('Could not read the selected file.');
    }
  };

  return (
    <Dialog open={open} onOpenChange={next => !next && close()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import bot</DialogTitle>
          <DialogDescription>
            Choose a shared bot .json file or paste its JSON below. You&apos;ll
            review its settings before creating it.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={e => void onFileChange(e)}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => fileRef.current?.click()}
            >
              <UploadIcon size={13} />
              Choose .json file
            </Button>
            <span className="type-small text-muted-soft">
              or paste JSON below
            </span>
          </div>

          <Textarea
            dir="ltr"
            aria-label="Bot JSON"
            value={text}
            onChange={e => {
              setText(e.target.value);
              if (error) setError(null);
            }}
            placeholder='{"format": "n8n-werk-bot", "version": 1, "bot": { ... }}'
            className="min-h-44 font-mono text-xs"
            spellCheck={false}
          />

          {error && (
            <Alert variant="destructive">
              <AlertCircleIcon size={15} />
              <AlertTitle>Couldn&apos;t import bot</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button disabled={!text.trim()} onClick={() => submit(text)}>
            Review &amp; import
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
