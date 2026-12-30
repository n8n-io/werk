import {WERK_PRIVACY_URL, WERK_TERMS_URL} from '@n8n-werk/protocol/constants';
import {
  ChevronRightIcon,
  CornerDownLeftIcon,
  FlaskConicalIcon,
} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {Logo} from '@/components/logo';
import {cn} from '@/lib/utils';

import {
  DEFAULT_SUBTAB,
  FEATURE_SUBTABS,
  type FeatureId,
  SHOWCASE_FEATURES,
} from './showcase-features';
import {ShowcaseStage} from './showcase-stages';

/** Contextual title, 1-line description, and interaction hint for each tab/sub-tab. */
const SUBTAB_COPY: Record<
  string,
  {title: string; description: string; hint: string}
> = {
  'bots-team:spawn': {
    title: 'Threads for deep work',
    description:
      'Run multi-step work across your docs, inbox, and connected apps, with scheduled follow-ups built in.',
    hint: 'Click the activity line to expand or fold the steps.',
  },
  'bots-team:team': {
    title: 'Bots that team up',
    description:
      'Specialised bots run on a schedule and hand tasks off to each other automatically.',
    hint: 'Weekly Digest asks Customer Inbox for trends, then hands the fix to Docs Writer.',
  },
  'bots-team:trigger': {
    title: 'Bots that wake on triggers',
    description:
      'Wake a bot automatically when a thread finishes, code is saved, or something needs your reply.',
    hint: 'Pick a trigger example below to see which bot wakes up.',
  },
  'prototypes:prototypes': {
    title: 'Compare interactive prototypes',
    description:
      'Test UI options side by side using your real components. Click around to try each variant live.',
    hint: 'Click either preview to expand it, or click Choose to pick your favourite.',
  },
  'prototypes:diagrams': {
    title: 'Live diagrams right in chat',
    description:
      'Map architectures and request flows as interactive diagrams instead of walls of text.',
    hint: 'Click any node in the diagram to inspect what that step does.',
  },
  'prototypes:views': {
    title: 'Rich views for data and metrics',
    description:
      'Turn metrics, schedules, and comparisons into native interactive cards you can scan at a glance.',
    hint: 'Switch between the Revenue and Support tabs inside the card.',
  },
  'browser:browser': {
    title: 'Built-in browser with persistent sign-ins',
    description:
      'Let Werk browse and extract data for you, or click Take over anytime to interact yourself.',
    hint: 'Click Take over to pause Werk, or select an invoice row.',
  },
  'browser:terminal': {
    title: 'Live terminals beside your thread',
    description:
      'Run dev servers, test suites, and shell commands in tabs right next to your conversation.',
    hint: 'Switch between the tests and dev server tabs.',
  },
  'browser:review': {
    title: 'Code review with pinned annotations',
    description:
      'Inspect diffs and pin comments on exact lines so Werk knows precisely what to change.',
    hint: 'Click Send to thread on the pinned line-42 note.',
  },
  'memory:': {
    title: 'Remembers how you work across every thread',
    description:
      'Learns your preferences and workspace facts, and always lets you edit or forget anything.',
    hint: 'Edit the memory inline, or click Remember / Cancel to try it.',
  },
  'mods:sidebar': {
    title: 'Custom sidebar panels',
    description:
      'Pin live views from Linear, Notion, or your own trackers right beside your thread.',
    hint: 'Click any Linear issue to toggle its status, or click Start thread to hand it to Werk.',
  },
  'mods:rail': {
    title: 'Full-page apps in the left rail',
    description:
      'Add your own icon to the left rail to open a custom dashboard combining your connected apps.',
    hint: 'Click icons in the left rail to switch between your custom Weekly Hub mod and Threads.',
  },
  'mods:topbar': {
    title: 'Live status badges & quick shortcuts',
    description:
      'Add status pills to the top bar, composer banners, or command palette shortcuts, and turn them on or off anytime.',
    hint: 'Toggle the mod switch, or check off the last item to see the top bar badge turn green.',
  },
  'apps:': {
    title: 'Work across all your tools in one thread',
    description:
      'Connect Gmail, Calendar, Drive, Linear, Notion, and more, then pull them in with @.',
    hint: 'Mention any connected app with @ and Werk coordinates across all of them in one turn.',
  },
};

/**
 * First onboarding step: left brand rail with interactive feature tour and primary Get started CTA,
 * paired with a live preview stage on the right.
 */
export function WelcomeStep({onStart}: {onStart: () => void}) {
  const [activeId, setActiveId] = useState<FeatureId>('bots-team');
  const [subTabs, setSubTabs] = useState<Record<FeatureId, string>>(() => ({
    ...DEFAULT_SUBTAB,
  }));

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

  const options = FEATURE_SUBTABS[feature.id];
  const currentSubTab = subTabs[feature.id] ?? '';
  const copy = SUBTAB_COPY[`${feature.id}:${currentSubTab}`];

  return (
    <div
      key="welcome"
      className="flex w-full max-w-[960px] flex-col gap-3.5 animate-in fade-in slide-in-from-bottom-2 duration-200"
    >
      <div className="mb-5 flex justify-center">
        <div className="inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-full border border-hairline-soft bg-surface/90 px-3 py-1 text-[12px] text-muted-ink shadow-[0_2px_10px_-4px_rgba(0,0,0,0.35)]">
          <span className="inline-flex items-center gap-1 font-medium text-attention-ink">
            <FlaskConicalIcon className="size-3.5 shrink-0" />
            Research preview
          </span>
          <span aria-hidden="true" className="text-hairline-strong">
            ·
          </span>
          <span className="text-muted-soft">
            Features may change and rough edges are expected.
          </span>
        </div>
      </div>

      <div className="grid w-full grid-cols-1 gap-6 md:grid-cols-[264px_minmax(0,1fr)] md:items-stretch md:gap-x-10 md:gap-y-4">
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
                      'flex items-center justify-between gap-2 rounded-lg px-3 py-1.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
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
                    {selected && (
                      <ChevronRightIcon className="size-3.5 shrink-0 text-muted-soft" />
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-6 flex flex-col gap-3">
            <p className="px-1 text-[11.5px] leading-relaxed text-muted-soft">
              By clicking Get started, you agree to the{' '}
              <a
                href={WERK_TERMS_URL}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-muted-ink underline decoration-hairline-strong underline-offset-2 transition-colors hover:text-ink"
              >
                n8n Werk Terms of Use
              </a>
              . Our{' '}
              <a
                href={WERK_PRIVACY_URL}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-muted-ink underline decoration-hairline-strong underline-offset-2 transition-colors hover:text-ink"
              >
                Privacy Policy
              </a>{' '}
              explains how Werk uses data.
            </p>
            <button
              type="button"
              onClick={onStart}
              className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-ink px-4 text-[13.5px] font-medium text-canvas shadow-[0_1px_0_0_rgba(255,255,255,0.12)_inset,0_10px_24px_-12px_rgba(0,0,0,0.65)] transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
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
          <div className="shrink-0 border-b border-hairline-soft bg-surface px-5 pt-4">
            <div className="text-[14px] font-semibold text-ink">
              {copy?.title ?? feature.title}
            </div>
            <p className="mt-1 text-[12.5px] leading-snug text-muted-soft">
              {copy?.description ?? feature.subtitle}
            </p>

            {options ? (
              <div
                role="tablist"
                aria-label={`${feature.shortLabel} views`}
                className="mt-3.5 flex items-center gap-5"
              >
                {options.map(opt => {
                  const Icon = opt.icon;
                  const active = currentSubTab === opt.value;

                  return (
                    <button
                      key={opt.value}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() =>
                        setSubTabs(prev => ({
                          ...prev,
                          [feature.id]: opt.value,
                        }))
                      }
                      className={cn(
                        'relative inline-flex items-center gap-1.5 pb-2.5 text-[12px] font-medium transition-colors',
                        active
                          ? 'text-ink'
                          : 'text-muted-soft hover:text-muted-ink',
                      )}
                    >
                      <Icon className="size-3.5 shrink-0" />
                      {opt.label}
                      {active && (
                        <span className="absolute inset-x-0 bottom-[-1px] h-[2px] rounded-full bg-ink" />
                      )}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="h-4" />
            )}
          </div>

          <div className="min-h-[340px] flex-1 overflow-y-auto">
            <ShowcaseStage id={feature.id} subTab={currentSubTab} />
          </div>

          {copy?.hint && (
            <div className="shrink-0 border-t border-hairline-soft bg-surface/60 px-5 py-2 text-center text-[11px] text-muted-soft">
              {copy.hint}
            </div>
          )}
        </div>

        <p className="mb-2 px-1 text-center text-[11.5px] leading-relaxed text-muted-soft md:col-start-2">
          Werk shares usage data and crash reports with n8n to improve the app.
          You can turn this off in Settings.
        </p>
      </div>
    </div>
  );
}
