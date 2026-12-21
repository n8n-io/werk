import type {
  ModRenderContext,
  ModUiRenderResult,
} from '@n8n-werk/protocol/host-api/mods';
import {checkView} from '@n8n-werk/protocol/host-api/views';
import {AlertCircleIcon, Loader2Icon, RefreshCwIcon} from 'lucide-react';
import {
  Component,
  type ErrorInfo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {Button} from '@/components/ui/button';
import {ViewCard} from '@/features/views/view-card';
import {host, previewSrc} from '@/lib/host';
import {notify} from '@/lib/notify';
import {cn} from '@/lib/utils';

import {useModUiContext} from './use-mod-ui';

interface BoundaryProps {
  title: string;
  children: ReactNode;
}

interface BoundaryState {
  error: Error | null;
}

class ModSlotErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = {error: null};

  static getDerivedStateFromError(error: Error): BoundaryState {
    return {error};
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`[mod-slot:${this.props.title}] render error:`, error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          role="alert"
          className="m-3 rounded-(--radius-control) border border-error-ink/25 bg-error-soft p-3 text-error-ink"
        >
          <div className="flex items-center gap-2 font-medium type-small">
            <AlertCircleIcon size={14} aria-hidden="true" />
            <span>{this.props.title} crashed</span>
          </div>
          <p className="mt-1 opacity-90 type-caption">
            {this.state.error.message}
          </p>
        </div>
      );
    }

    return this.props.children;
  }
}

const ROOT_THEME_VARS = [
  '--color-canvas',
  '--color-floor',
  '--color-surface',
  '--color-surface-soft',
  '--color-ink',
  '--color-muted',
  '--color-muted-soft',
  '--color-hairline',
  '--color-hairline-soft',
  '--color-primary',
  '--color-on-primary',
  '--color-attention-ink',
  '--color-selected',
  '--color-success-ink',
  '--color-success-soft',
  '--color-warning-ink',
  '--color-warning-soft',
  '--color-error-ink',
  '--color-error-soft',
  '--font-sans',
  '--font-mono',
] as const;

function collectThemeVars(): {
  vars: Record<string, string>;
  colorMode: string;
} {
  const cs = getComputedStyle(document.documentElement);
  const vars: Record<string, string> = {};

  for (const name of ROOT_THEME_VARS) {
    const value = cs.getPropertyValue(name).trim();
    if (value) vars[name] = value;
  }

  // Map Tailwind @theme aliases that mod HTML commonly references.
  if (vars['--color-muted']) {
    vars['--color-muted-ink'] = vars['--color-muted'];
  }

  if (vars['--color-primary']) {
    vars['--color-accent'] = vars['--color-primary'];
  }

  if (vars['--color-attention-ink'] || vars['--color-primary']) {
    vars['--color-accent-ink'] =
      vars['--color-attention-ink'] ?? vars['--color-primary']!;
  }

  const colorMode = document.documentElement.dataset.colorMode || 'dark';

  return {vars, colorMode};
}

function SandboxedModHtml({
  modId,
  title,
  url,
  html,
  className,
}: {
  modId: string;
  title: string;
  url?: string;
  html: string;
  className?: string;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const {subscribeEvent} = useModUiContext();
  const [nonce] = useState(() => {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);

    return `${modId}-${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
  });

  const frameSrc = useMemo(() => {
    if (!url) return undefined;
    const base = previewSrc(url);
    const sep = base.includes('?') ? '&' : '?';

    return `${base}${sep}nonce=${encodeURIComponent(nonce)}`;
  }, [url, nonce]);

  const fallbackSrcDoc = useMemo(() => {
    if (frameSrc) return undefined;
    const meta = `<meta name="loop-mod-nonce" content="${nonce.replace(/"/g, '&quot;')}">`;

    if (/<head[^>]*>/i.test(html)) {
      return html.replace(
        /<head([^>]*)>/i,
        (_, attrs: string) => `<head${attrs}>${meta}`,
      );
    }

    return `${meta}${html}`;
  }, [frameSrc, html, nonce]);

  const pushTheme = useCallback(() => {
    const target = iframeRef.current?.contentWindow;
    if (!target) return;
    const {vars, colorMode} = collectThemeVars();
    // Sandboxed iframe (no allow-same-origin) has an opaque 'null' origin, so '*' is required;
    // the 128-bit per-mount nonce + e.source check authenticate the channel.
    target.postMessage(
      {__loopModNonce: nonce, type: 'theme', vars, colorMode},
      '*',
    );
  }, [nonce]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== iframeRef.current?.contentWindow) return;
      const d = e.data as
        | {
            __loopModNonce?: string;
            type?: string;
            reqId?: number;
            method?: string;
            payload?: unknown;
          }
        | undefined;

      if (!d || d.__loopModNonce !== nonce) return;

      if (d.type === 'ready') {
        pushTheme();

        return;
      }

      if (d.type !== 'rpc' || !d.method) return;

      const reqId = d.reqId;
      void host
        .modsRpc({id: modId, method: d.method, payload: d.payload})
        .then(value => {
          iframeRef.current?.contentWindow?.postMessage(
            {__loopModNonce: nonce, type: 'rpc-res', reqId, ok: true, value},
            '*',
          );
        })
        .catch(err => {
          iframeRef.current?.contentWindow?.postMessage(
            {
              __loopModNonce: nonce,
              type: 'rpc-res',
              reqId,
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            },
            '*',
          );
        });
    };

    window.addEventListener('message', onMessage);

    const offEvt = subscribeEvent(modId, payload => {
      iframeRef.current?.contentWindow?.postMessage(
        {
          __loopModNonce: nonce,
          type: 'event',
          event: payload.event,
          data: payload.data,
        },
        '*',
      );
    });

    const mo = new MutationObserver(() => pushTheme());
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-color-mode', 'data-theme', 'class'],
    });

    return () => {
      window.removeEventListener('message', onMessage);
      offEvt();
      mo.disconnect();
    };
  }, [modId, nonce, subscribeEvent, pushTheme]);

  return (
    <iframe
      ref={iframeRef}
      title={title}
      sandbox="allow-scripts allow-forms"
      src={frameSrc}
      srcDoc={fallbackSrcDoc}
      onLoad={pushTheme}
      className={cn('h-full w-full border-0 bg-canvas', className)}
    />
  );
}

/**
 * Renders a mod-contributed panel or rail page. Supports both declarative `ViewSpec`
 * (rendered natively with `ViewCard`) and custom HTML inside a sandboxed `rokura-preview:` iframe.
 */
export function ModSlotRenderer({
  modId,
  kind,
  slotId,
  title,
  context,
  className,
}: {
  modId: string;
  kind: 'panel' | 'rail';
  slotId: string;
  title: string;
  context?: ModRenderContext;
  className?: string;
}) {
  const {subscribeEvent, revision} = useModUiContext();
  const [result, setResult] = useState<ModUiRenderResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const stableContext = useMemo<ModRenderContext>(
    () => ({
      threadId: context?.threadId,
      projectId: context?.projectId,
      workspacePath: context?.workspacePath,
      branch: context?.branch,
    }),
    [
      context?.threadId,
      context?.projectId,
      context?.workspacePath,
      context?.branch,
    ],
  );

  const load = useCallback(async () => {
    try {
      const next = await host.modsUiRender({
        modId,
        kind,
        slotId,
        context: stableContext,
      });

      setError(null);
      setResult(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [modId, kind, slotId, stableContext]);

  useEffect(() => {
    let active = true;
    void host
      .modsUiRender({
        modId,
        kind,
        slotId,
        context: stableContext,
      })
      .then(next => {
        if (!active) return;
        setError(null);
        setResult(next);
        setLoading(false);
      })
      .catch(err => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [modId, kind, slotId, stableContext, revision]);

  // For declarative views, automatically re-render when the host mod calls ctx.emit(...).
  useEffect(() => {
    return subscribeEvent(modId, () => {
      if (result?.kind === 'view') {
        void load();
      }
    });
  }, [modId, result?.kind, subscribeEvent, load]);

  const handleRpc = useCallback(
    async (
      method: string,
      payload?: unknown,
      formValues?: Record<string, unknown>,
    ) => {
      try {
        const merged =
          payload && typeof payload === 'object' && !Array.isArray(payload)
            ? {
                ...stableContext,
                ...(formValues ? {values: formValues} : {}),
                ...(payload as Record<string, unknown>),
              }
            : formValues
              ? {...stableContext, payload, values: formValues}
              : (payload ?? stableContext);

        await host.modsRpc({id: modId, method, payload: merged});
        await load();
      } catch (err) {
        notify(
          err instanceof Error ? err.message : `Action "${method}" failed`,
          'error',
        );
      }
    },
    [modId, stableContext, load],
  );

  const viewCheck = useMemo(() => {
    if (result?.kind !== 'view') return null;

    return checkView(result.view.spec);
  }, [result]);

  const isRailHtml = kind === 'rail' && result?.kind === 'html';

  return (
    <ModSlotErrorBoundary title={title}>
      <div
        data-mod-slot={`${kind}:${modId}:${slotId}`}
        className={cn(
          'flex h-full min-h-0 flex-col',
          kind === 'rail'
            ? isRailHtml
              ? 'h-full w-full'
              : 'mx-auto w-full max-w-[1040px] px-6 py-5'
            : 'p-3',
          className,
        )}
      >
        {kind === 'rail' && <h1 className="sr-only">{title}</h1>}
        {error ? (
          <div
            role="alert"
            className={cn(
              'rounded-(--radius-control) border border-error-ink/25 bg-error-soft p-3 text-error-ink',
              isRailHtml && 'm-4',
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-medium type-small">
                <AlertCircleIcon size={14} aria-hidden="true" />
                <span>Could not render {title}</span>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void load()}
                className="h-6 px-2 text-error-ink type-caption"
              >
                <RefreshCwIcon size={12} aria-hidden="true" />
                Retry
              </Button>
            </div>
            <p className="mt-1 opacity-90 type-caption">{error}</p>
          </div>
        ) : loading && !result ? (
          <div
            role="status"
            aria-live="polite"
            className="flex items-center gap-2 py-6 text-muted-ink type-caption"
          >
            <Loader2Icon
              size={14}
              aria-hidden="true"
              className="motion-safe:animate-spin"
            />
            <span>Loading {title}…</span>
          </div>
        ) : result?.kind === 'view' ? (
          viewCheck && !viewCheck.ok ? (
            <div
              role="alert"
              className="rounded-(--radius-control) border border-warning-ink/25 bg-warning-soft p-3 text-warning-ink"
            >
              <div className="flex items-center gap-2 font-medium type-small">
                <AlertCircleIcon size={14} aria-hidden="true" />
                <span>Invalid ViewSpec in {title}</span>
              </div>
              <p className="mt-1 opacity-90 type-caption">
                {viewCheck.problems.join(' · ')}
              </p>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto">
              <ViewCard
                callId={`mod:${modId}:${slotId}`}
                input={result.view}
                onRpc={handleRpc}
              />
            </div>
          )
        ) : result?.kind === 'html' ? (
          <SandboxedModHtml
            modId={modId}
            title={title}
            url={result.url}
            html={result.html}
            className={
              kind === 'rail'
                ? 'min-h-0 flex-1'
                : 'min-h-[240px] flex-1 rounded-(--radius-control) border border-hairline-soft'
            }
          />
        ) : null}
      </div>
    </ModSlotErrorBoundary>
  );
}
