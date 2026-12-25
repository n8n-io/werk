/** A model under test, reached through Bifrost. */
export interface EvalModel {
  /** Short name used in file names and flags. */
  key: string;
  name: string;
  /** Bifrost's route for it: `<provider>/<model>`. Loop sees it as `bifrost/<route>`. */
  route: string;
  /** Left out to run at the effort Loop itself defaults to, which is what users get. Set only to compare levels. */
  effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export const MODELS: EvalModel[] = [
  {
    key: 'sonnet-5.6',
    name: 'Claude Sonnet 5.6',
    route: 'anthropic/claude-sonnet-5-6',
  },
  {
    key: 'opus-5.6',
    name: 'Claude Opus 5.6',
    route: 'anthropic/claude-opus-5-6',
  },
  {
    key: 'gpt-6.2-sol',
    name: 'GPT-6.2 Sol',
    route: 'openai/gpt-6.2-sol',
  },
  {
    key: 'gpt-6.1-terra',
    name: 'GPT-6.1 Terra',
    route: 'openai/gpt-6.1-terra',
  },
  {
    key: 'gemini-4-neon',
    name: 'Gemini 4 Neon',
    route: 'gemini/gemini-4-neon',
  },
  {
    key: 'gemini-helium',
    name: 'Gemini Helium',
    route: 'gemini/gemini-helium',
  },
];

/** Grades what code can't. Fixed for every run, so a score moves only when Loop or the model under test changed. */
export const JUDGE: EvalModel = {
  key: 'sonnet-5.6',
  name: 'Claude Sonnet 5.6',
  route: 'anthropic/claude-sonnet-5-6',
};

export function modelByKey(key: string): EvalModel {
  const found = MODELS.find(m => m.key === key || m.route === key);
  if (!found)
    throw new Error(
      `Unknown model "${key}". Known: ${MODELS.map(m => m.key).join(', ')}.`,
    );

  return found;
}
