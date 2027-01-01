import type {ModView} from '@n8n-werk/protocol/host-api/mods';

import {newAskLines} from './mod-permissions';

/** What a mod asks for beyond what the user agreed to, in the question before it runs again. */
export function NewAsks({mod, intro}: {mod: ModView; intro?: string}) {
  if (!mod.newAsks) return null;

  return (
    <div className="mt-2 type-caption text-pretty text-ink">
      {intro && <p>{intro}</p>}
      <ul
        aria-label="New since you last agreed"
        className="mt-1 list-disc pl-4 break-words"
      >
        {newAskLines(mod.newAsks).map(line => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
