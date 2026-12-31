/** The part of `WerkWindow` this mod uses, as in the app's `werk.d.ts`. */
export interface WerkQuestionOption {
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface WerkQuestionItem {
  id: string;
  type: 'choice' | 'confirm' | 'text';
  prompt: string;
  details?: string;
  options: WerkQuestionOption[];
  multiple: boolean;
  allowsText: boolean;
  multiline?: boolean;
  placeholder?: string;
  default?: string;
}

export interface WerkQuestion {
  id: string;
  thread: string;
  title: string;
  questions: WerkQuestionItem[];
}

declare global {
  const werk: {
    readonly mod: {readonly id: string; readonly name: string};
    onStop(fn: () => void): void;
    commands: {
      register(command: {
        id: string;
        title: string;
        keywords?: string;
        run(): void;
      }): () => void;
    };
    keys: {on(keys: string, run: (event: KeyboardEvent) => void): () => void};
    focus: {
      set(region: 'sidebar' | 'transcript' | 'composer' | 'panel'): boolean;
    };
    ui: {style(css: string): () => void};
    questions: {
      watch(fn: (questions: WerkQuestion[]) => void): () => void;
      answer(id: string, answers: Record<string, string | string[]>): boolean;
    };
    storage: {
      get<T = unknown>(key: string): T | undefined;
      set(key: string, value: unknown): void;
    };
  };
}
