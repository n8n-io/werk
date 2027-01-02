// Internal Monaco modules used to work around a Monaco 0.52 disposal bug in monaco.ts.
declare module 'monaco-editor/esm/vs/base/browser/ui/hover/hoverDelegateFactory' {
  export function setHoverDelegateFactory(
    factory: (placement: string, enableInstantHover: boolean) => unknown,
  ): void;
}

declare module 'monaco-editor/esm/vs/base/browser/touch' {
  export const Gesture: {
    ignoreTarget(element: HTMLElement): {dispose(): void};
  };
}

declare module 'monaco-editor/esm/vs/editor/standalone/browser/standaloneServices' {
  export namespace StandaloneServices {
    export function initialize(overrides: Record<string, unknown>): {
      createInstance(ctor: unknown, ...args: unknown[]): unknown;
    };
  }
}

declare module 'monaco-editor/esm/vs/platform/hover/browser/hover' {
  export const WorkbenchHoverDelegate: unknown;
}
