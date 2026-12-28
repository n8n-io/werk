import {
  type Middleware,
  minimalReasoning,
  resolveModel,
  summarizeAction,
  withUsage,
} from '@n8n-werk/core';
import {
  BROWSER_APP,
  type BotAccess,
  accessIn,
} from '@n8n-werk/protocol/host-api/bots';

import type {AppContext} from '../app-context';
import {autoSmallModelConfig} from '../thread-model';
import type {StoredBot} from './bots';

/** The small model the user picked, else the default model's provider's own small one, as titles use; null without one. */
export function smallModel(ctx: Pick<AppContext, 'settings' | 'catalog'>) {
  const {settings} = ctx;
  const chosen = settings.smallModel;
  const config = chosen ?? settings.modelFor(null);
  const connection = config && settings.connection(config.id);
  if (!connection) return null;

  return resolveModel(
    chosen
      ? minimalReasoning(connection.config)
      : autoSmallModelConfig(ctx, connection),
    connection.keys,
    connection.env,
    {},
    {},
  );
}

const accessOf = (bot: StoredBot, server: string): BotAccess =>
  accessIn(bot.access, server);

/**
 * A bot's own limits on its apps and the browser, applied over the thread's approval policy: an app it may only read refuses changes,
 * one set to ask asks before every change, one set to `auto` goes ahead. Questions about an app also get a plain
 * sentence saying what the call would do, so the card doesn't show only the raw request.
 */
export function botGate(
  ctx: Pick<AppContext, 'settings' | 'catalog'>,
  bot: () => StoredBot | undefined,
): Middleware {
  return {
    name: 'bot-access',
    async gate(call, gate) {
      // `readOnly` is the tool's own account (an MCP server's read-only hint); a tool without one counts as a change.
      const b = bot();
      if (!b || !gate || gate.action.kind !== 'mcp') return gate;
      const {action} = gate;
      const access = accessOf(b, action.server);
      let decision = gate.decision;

      if (!gate.readOnly) {
        if (access === 'read') {
          return {
            ...gate,
            decision: 'deny',
            refusal:
              action.server === BROWSER_APP
                ? `${b.name} may only open and read pages in the browser, so it can't click, type or run scripts there. Tell the user what you would have done; they can let ${b.name} do more in the browser in its settings.`
                : `${b.name} may only read from ${action.server}, so it can't make changes there. Tell the user what you would have done; they can let ${b.name} do more in ${action.server} in its settings.`,
          };
        }

        if (access === 'ask' && decision === 'allow') decision = 'ask';
        if (access === 'auto' && decision === 'ask') decision = 'allow';
      }

      if (decision !== 'ask') return {...gate, decision};

      const small = smallModel(ctx);
      const summary =
        small &&
        (await withUsage(
          // The bot's own upkeep, in its conversation: the only thread its place has.
          {botId: b.id, workspaceId: b.workspaceId, threadId: b.threadId},
          () =>
            summarizeAction({
              model: small.model,
              providerOptions: small.providerOptions,
              server: action.server,
              tool: action.tool,
              input: action.input,
              abortSignal: call.signal,
            }),
        ));

      return {
        ...gate,
        decision,
        action: summary ? {...action, summary} : action,
      };
    },
  };
}
