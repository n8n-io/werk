import {type ComponentType, type ReactNode, useSyncExternalStore} from 'react';

export function deferred<P extends object>(
  load: () => Promise<ComponentType<P>>,
  fallback?: (props: P) => ReactNode,
): ComponentType<P> & {preload: () => void} {
  let result: {Component: ComponentType<P>} | {error: unknown} | undefined;
  let pending: Promise<void> | undefined;
  const read = () => result;

  const preload = () =>
    (pending ??= load().then(
      Component => {
        result = {Component};
      },
      (error: unknown) => {
        result = {error};
      },
    ));

  const subscribe = (notify: () => void) => {
    let live = true;

    if (!result) {
      void preload().then(() => {
        if (live) notify();
      });
    }

    return () => {
      live = false;
    };
  };

  function Deferred(props: P) {
    const loaded = useSyncExternalStore(subscribe, read, read);
    if (!loaded) return fallback?.(props) ?? null;
    if ('error' in loaded) throw loaded.error;

    return <loaded.Component {...props} />;
  }

  return Object.assign(Deferred, {preload});
}
