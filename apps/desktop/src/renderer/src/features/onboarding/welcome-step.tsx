import {ChevronRightIcon, CornerDownLeftIcon} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {Logo} from '@/components/logo';
import {cn} from '@/lib/utils';

import {type FeatureId, SHOWCASE_FEATURES} from './showcase-features';
import {ShowcaseStage} from './showcase-stages';

/**
 * First onboarding step: left brand rail with interactive feature tour and primary Get started CTA,
 * paired with a live preview stage on the right.
 */
export function WelcomeStep({onStart}: {onStart: () => void}) {
  const [activeId, setActiveId] = useState<FeatureId>('bots-team');
  const tabRefs = useRef<Partial<Record<FeatureId, HTMLButtonElement | null>>>(
    {},
  );

  const activeIndex = Math.max(
    0,
    SHOWCASE_FEATURES.findIndex(f => f.id === activeId),
  );

  const feature = SHOWCASE_FEATURES[activeIndex] ?? SHOWCASE_FEATURES[0];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      const step = (delta: number) => {
        e.preventDefault();
        const target =
          SHOWCASE_FEATURES[
            (activeIndex + delta + SHOWCASE_FEATURES.length) %
              SHOWCASE_FEATURES.length
          ];

        if (!target) return;
        setActiveId(target.id);

        if (document.activeElement?.getAttribute('role') === 'tab') {
          tabRefs.current[target.id]?.focus();
        }
      };

      if (e.key === 'ArrowDown') {
        step(1);
      } else if (e.key === 'ArrowUp') {
        step(-1);
      }
    };

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [activeIndex]);

  if (!feature) return null;

  return (
    <div
      key="welcome"
      className="grid w-full max-w-[940px] grid-cols-1 gap-6 animate-in fade-in slide-in-from-bottom-2 duration-200 md:grid-cols-[264px_minmax(0,1fr)] md:items-stretch"
    >
      <div className="flex flex-col justify-between">
        <div>
          <div className="px-1">
            <div className="flex size-11 items-center justify-center rounded-xl border border-hairline-soft bg-surface shadow-[0_8px_24px_-12px_rgba(0,0,0,0.45)]">
              <Logo size={22} animated />
            </div>
            <h1 className="mt-4 text-[21px] font-semibold tracking-[-0.025em] text-ink">
              n8n Werk
            </h1>
            <p className="mt-1 text-[13px] leading-relaxed text-muted-soft">
              Your daily workspace for agentic work
            </p>
          </div>

          <div className="my-3.5 border-t border-hairline-soft" />

          <p className="mb-2 px-3 text-[12px] text-muted-soft">
            Here is what you can do with n8n Werk
          </p>

          <div
            role="tablist"
            aria-orientation="vertical"
            aria-label="n8n Werk features"
            className="flex flex-col gap-1"
          >
            {SHOWCASE_FEATURES.map(f => {
              const Icon = f.icon;
              const selected = f.id === feature.id;

              return (
                <button
                  key={f.id}
                  ref={el => {
                    tabRefs.current[f.id] = el;
                  }}
                  role="tab"
                  type="button"
                  tabIndex={selected ? 0 : -1}
                  aria-selected={selected}
                  onClick={() => setActiveId(f.id)}
                  className={cn(
                    'flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
                    selected
                      ? 'bg-selected text-ink'
                      : 'text-muted-ink hover:bg-floor-hover hover:text-ink',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Icon
                      className={cn(
                        'size-4 shrink-0',
                        selected ? 'text-ink' : 'text-muted-soft',
                      )}
                    />
                    <span className="truncate text-[13px] font-medium">
                      {f.shortLabel}
                    </span>
                  </span>
                  <ChevronRightIcon
                    className={cn(
                      'size-3.5 shrink-0 text-muted-soft transition-opacity',
                      selected ? 'opacity-100' : 'opacity-0',
                    )}
                  />
                </button>
              );
            })}
          </div>
        </div>

        <div className="mt-4">
          <button
            type="button"
            onClick={onStart}
            className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-ink text-[14px] font-medium text-canvas shadow-sm transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Get started
            <kbd className="hidden items-center gap-0.5 rounded bg-canvas/15 px-1.5 py-0.5 font-sans text-[11px] font-normal text-canvas/80 sm:inline-flex">
              <CornerDownLeftIcon className="size-2.5" />
            </kbd>
          </button>
        </div>
      </div>

      <div
        key={feature.id}
        role="tabpanel"
        className="flex flex-col overflow-hidden rounded-2xl border border-hairline bg-surface-card/35 shadow-[0_12px_36px_-18px_rgba(0,0,0,0.28)] animate-in fade-in duration-150 md:h-[556px]"
      >
        <div className="min-h-[340px] flex-1 overflow-y-auto">
          <ShowcaseStage id={feature.id} />
        </div>
        <div className="shrink-0 border-t border-hairline-soft bg-surface px-5 py-3.5 md:h-[88px]">
          <div className="text-[14px] font-semibold text-ink">
            {feature.title}
          </div>
          <p className="mt-0.5 line-clamp-2 text-[12.5px] leading-relaxed text-muted-soft">
            {feature.subtitle}
          </p>
        </div>
      </div>
    </div>
  );
}
