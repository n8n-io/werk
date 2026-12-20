import {BotInput} from '@n8n-werk/protocol/host-api/bots';

/**
 * Which Bots page is open, or null for none: a bot's settings, or a new bot's when the id is null, filled in from
 * `draft` when Loop proposed one.
 */
export interface HubView {
  page: 'bot';
  id: string | null;
  draft?: BotInput;
}

export function isHubView(v: unknown): v is HubView | null {
  if (v === null) return true;
  if (typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;

  return (
    o.page === 'bot' &&
    (o.id === null || typeof o.id === 'string') &&
    (o.draft === undefined || BotInput.safeParse(o.draft).success)
  );
}
