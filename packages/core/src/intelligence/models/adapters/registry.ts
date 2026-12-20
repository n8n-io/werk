import type {AdapterId} from '@n8n-werk/protocol';

import type {Adapter} from './adapter.ts';
import {anthropic} from './anthropic.ts';
import {googleVertex} from './google-vertex.ts';
import {google} from './google.ts';
import {openaiCompatible} from './openai-compatible.ts';
import {openai} from './openai.ts';

export const adapters: Record<AdapterId, Adapter> = {
  anthropic,
  openai,
  google,
  'google-vertex': googleVertex,
  'openai-compatible': openaiCompatible,
};
