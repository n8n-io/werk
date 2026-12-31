import type {
  PortableApi,
  VoiceAppToolInput,
} from '@n8n-werk/protocol/host-api/ipc';

import type {VoiceAsk, VoiceConsent} from './voice-consent';
import type {VoiceToolResult} from './voice-types';

export interface VoiceAppToolRequest extends Omit<
  VoiceAppToolInput,
  'confirmed'
> {
  ask: VoiceAsk;
}

export type VoiceAppTool = (
  request: VoiceAppToolRequest,
) => Promise<VoiceToolResult>;

/** The tools agents change the app with, for the user. The host says what needs a yes; asking for it happens here. */
export function createVoiceAppTool(
  host: Pick<PortableApi, 'voiceAppTool'>,
  consent: VoiceConsent,
): VoiceAppTool {
  return async ({ask, ...input}) => {
    let result = await host.voiceAppTool({...input, confirmed: false});

    if (result.status === 'ask') {
      const wait = consent(result.what, ask, input);
      if (wait) return wait;
      result = await host.voiceAppTool({...input, confirmed: true});
    }

    if ('what' in result) {
      return {
        ok: false,
        summary: `Only the user can do this: ${result.what}`,
        detail:
          'It needs a key, a secret or a choice they make themselves in Settings. Say so and offer to open that page.',
      };
    }

    return {
      ok: result.status === 'done',
      summary: result.summary,
      ...(result.status === 'done'
        ? {data: {output: result.output}}
        : {detail: result.output}),
    };
  };
}
