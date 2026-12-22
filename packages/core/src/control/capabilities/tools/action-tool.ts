import type {AppDomain} from '@n8n-werk/protocol';
import type {z} from 'zod';

import {type AppToolDef, appTool} from '../app/app-tool.ts';
import {type Tool, type ToolDef, toolFromDef} from './define-tool.ts';

/**
 * Multi-action tools: one tool whose `action` field picks what a call does, with a flat schema the model sees (every
 * action's fields optional side by side). `actionTool` checks the fields each action needs before the tool's own code
 * runs, so the tool doesn't throw "remember needs text." by hand.
 */

/**
 * A field an action needs: its name, or how the error names it and what counts as given. By default any truthy value
 * counts; `trim` wants a string with more than whitespace, `defined` anything but undefined (an empty string too).
 */
type Need<I> =
  | (keyof I & string)
  | {field: keyof I & string; as?: string; check?: 'trim' | 'defined'};

/** The fields each action needs, by action. Actions not listed need none. */
export type ActionNeeds<I extends {action: string}> = {
  readonly [A in I['action']]?: readonly Need<I>[];
};

/** Throws "<action> needs <field> and <field>.", naming the fields the call's action needs that it left out. */
function checkNeeds<I extends {action: string}>(
  needs: ActionNeeds<I>,
  input: I,
): void {
  const list: readonly Need<I>[] | undefined =
    needs[input.action as I['action']];

  if (!list?.length) return;

  const missing = list
    .map(n => (typeof n === 'string' ? {field: n} : n))
    .filter(({field, check}) => {
      const value = input[field] as unknown;
      if (check === 'defined') return value === undefined;
      if (check === 'trim') return !(typeof value === 'string' && value.trim());

      return !value;
    });

  if (missing.length)
    throw new Error(
      `${input.action} needs ${missing.map(n => n.as ?? n.field).join(' and ')}.`,
    );
}

type ActionSchema = z.ZodType<{action: string}>;

/** A tool from `toolFromDef`, with each action's fields checked before `run`. */
export function actionTool<S extends ActionSchema>(
  def: ToolDef<S> & {needs: ActionNeeds<z.infer<S>>},
): Tool {
  const {needs, ...rest} = def;

  return toolFromDef({
    ...rest,
    run(input, ctx) {
      checkNeeds(needs, input);

      return rest.run(input, ctx);
    },
  });
}

/** An `appTool`, with each action's fields checked before it proposes a change (or decides the call only reads). */
export function appActionTool<D extends AppDomain, S extends ActionSchema>(
  def: AppToolDef<D, S> & {needs: ActionNeeds<z.infer<S>>},
): Tool {
  const {needs, ...rest} = def;

  return appTool({
    ...rest,
    propose(input) {
      checkNeeds(needs, input);

      return rest.propose(input);
    },
  });
}
