import type {Bot} from '@n8n-werk/protocol/host-api/bots';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {BotIcon} from 'lucide-react';
import {memo, useMemo} from 'react';

import type {BotsLoadStatus} from '@/features/bots/use-bots';

import {SectionHeader} from './mobile-primitives';
import {MobileBotRow} from './mobile-rows';

export const MobileBotsView = memo(function MobileBotsView({
  bots,
  status = 'ready',
  error = null,
  onRetry,
  botThreadById,
  onOpenBot,
  onBotSettings,
  onNewBot,
}: {
  bots: Bot[];
  status?: BotsLoadStatus;
  error?: string | null;
  onRetry?: () => void;
  botThreadById: Map<string, ThreadSummary>;
  onOpenBot: (bot: Bot) => void;
  onBotSettings: (bot: Bot) => void;
  onNewBot: () => void;
}) {
  const {activeBots, idleBots} = useMemo(() => {
    const active: Bot[] = [];
    const idle: Bot[] = [];

    for (const b of bots) {
      const bt = botThreadById.get(b.threadId);

      if (
        bt &&
        (bt.status === 'waiting' || bt.status === 'running' || bt.unread)
      ) {
        active.push(b);
      } else {
        idle.push(b);
      }
    }

    return {activeBots: active, idleBots: idle};
  }, [bots, botThreadById]);

  if (bots.length === 0 && status === 'error') {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-floor text-muted-ink">
          <BotIcon size={22} strokeWidth={1.6} />
        </span>
        <div className="space-y-1">
          <p className="text-[14px] font-semibold text-ink">
            Couldn&apos;t load bots
          </p>
          <p className="text-[12.5px] text-muted-ink">
            {error || 'The bots list could not be loaded right now.'}
          </p>
        </div>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-1 min-h-[38px] rounded-[var(--radius-control)] bg-ink px-4 py-1.5 text-[13px] font-medium text-surface transition-colors hover:bg-ink/85"
          >
            Try again
          </button>
        )}
      </div>
    );
  }

  if (bots.length === 0 && status === 'loading') {
    return (
      <div className="flex flex-col items-center px-6 py-16 text-center">
        <p className="text-[12.5px] text-muted-soft">Loading bots…</p>
      </div>
    );
  }

  if (bots.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
        <span className="flex size-12 items-center justify-center rounded-2xl bg-floor text-muted-ink">
          <BotIcon size={22} strokeWidth={1.6} />
        </span>
        <div className="space-y-1">
          <p className="text-[14px] font-semibold text-ink">No bots yet</p>
          <p className="text-[12.5px] text-muted-ink">
            Create an automation to handle routines, reviews, and alerts.
          </p>
        </div>
        <button
          type="button"
          onClick={onNewBot}
          className="mt-1 min-h-[38px] rounded-[var(--radius-control)] bg-ink px-4 py-1.5 text-[13px] font-medium text-surface transition-colors hover:bg-ink/85"
        >
          New bot
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col pt-1">
      {activeBots.length > 0 && (
        <section className="mb-1">
          <SectionHeader label="Active" count={activeBots.length} />
          <div className="flex flex-col">
            {activeBots.map((bot, i) => (
              <MobileBotRow
                key={bot.id}
                bot={bot}
                thread={botThreadById.get(bot.threadId)}
                divider={i < activeBots.length - 1}
                onOpen={onOpenBot}
                onSettings={onBotSettings}
              />
            ))}
          </div>
        </section>
      )}

      {idleBots.length > 0 && (
        <section>
          <SectionHeader
            label={activeBots.length > 0 ? 'All bots' : 'Bots'}
            count={idleBots.length}
          />
          <div className="flex flex-col">
            {idleBots.map((bot, i) => (
              <MobileBotRow
                key={bot.id}
                bot={bot}
                thread={botThreadById.get(bot.threadId)}
                divider={i < idleBots.length - 1}
                onOpen={onOpenBot}
                onSettings={onBotSettings}
              />
            ))}
          </div>
        </section>
      )}
    </div>
  );
});
