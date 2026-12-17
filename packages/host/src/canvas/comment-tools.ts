import {type ExtraTools, fail, ok, toolFromDef} from '@n8n-loop/core';
import {
  anchorLabel,
  LIST_COMMENTS,
  MAX_COMMENT_TEXT,
  REPLY_TO_COMMENT,
} from '@n8n-loop/protocol/host-api/comments';
import {z} from 'zod';

import {readComments, replyAsAgent} from './comments';

const ReplyInput = z.object({
  comment: z
    .number()
    .int()
    .min(1)
    .describe('The comment\'s number, e.g. 3 for "#3".'),
  text: z
    .string()
    .trim()
    .min(1)
    .max(MAX_COMMENT_TEXT)
    .describe(
      'Your answer, shown on the pin. Plain text, a few sentences at most.',
    ),
  resolve: z
    .boolean()
    .optional()
    .describe(
      'true when the comment is done: you changed what it asked for, or it needs nothing more.',
    ),
});

const ListInput = z.object({
  status: z.enum(['open', 'all']).optional().describe('Default open.'),
});

/**
 * The agent's side of comments on page artifacts: answer a pinned comment on its pin, and read the threads again.
 * The comments themselves come in as a user message from the app (see commentsMessage).
 */
export function commentTools({threadDir}: {threadDir: string}): ExtraTools {
  return {
    tools: {
      [REPLY_TO_COMMENT]: toolFromDef({
        description:
          'Answer a comment the user pinned on a page you showed. The answer shows on the pin, next to the comment. Use one call per comment.',
        schema: ReplyInput,
        async run(input) {
          try {
            const t = replyAsAgent(
              threadDir,
              input.comment,
              input.text,
              input.resolve === true,
            );

            return ok(
              `Answered #${t.n}${input.resolve ? ' and resolved it' : ''}. The answer shows on its pin; don't repeat it in your reply.`,
              `#${t.n}`,
            );
          } catch (err) {
            return fail(err instanceof Error ? err.message : String(err));
          }
        },
      }),
      [LIST_COMMENTS]: toolFromDef({
        description:
          'List the comment threads the user pinned on the pages in this thread: number, where the pin is, the messages and the status.',
        schema: ListInput,
        async run(input) {
          // Only what the user sent: a comment they keep unsent isn't for the agent yet.
          const threads = readComments(threadDir)
            .filter(t => input.status === 'all' || t.status === 'open')
            .map(t => ({
              ...t,
              messages: t.messages.filter(m => m.state === 'sent'),
            }))
            .filter(t => t.messages.length);

          if (!threads.length) return ok('No comments.', 'No comments');

          const text = threads
            .map(t => {
              const lines = t.messages
                .map(
                  m => `  ${m.author === 'agent' ? 'you' : 'user'}: ${m.text}`,
                )
                .join('\n');

              return `#${t.n} [${t.status}] on ${anchorLabel(t.anchor)}, page ${t.page} of "${t.group}", made on v${t.version}\n${lines}`;
            })
            .join('\n\n');

          return ok(text, `${threads.length} comments`);
        },
      }),
    },
    sections: [
      {
        slot: 'app',
        title: 'Comments on pages',
        body: `The user can pin comments on pages you show with show_page. They reach you as a message that starts with "A comment on the page" or "N comments on the page". Answer each comment with ${REPLY_TO_COMMENT}, and set resolve when it's done. When a comment asks for a change, change the page and show it again with show_page, then answer the comment.`,
      },
    ],
  };
}
