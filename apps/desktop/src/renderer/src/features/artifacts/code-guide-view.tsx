import type {CodeGuideSnapshot} from '@n8n-werk/protocol/host-api/code-guide';
import {cn} from 'cn';
import {ChevronLeftIcon, FileCode2Icon, ListIcon, XIcon} from 'lucide-react';
import {useCallback, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

import {Markdown} from '@/components/markdown';
import {CodeViewer} from '@/features/changes/lazy-viewers';
import {MobileSheet} from '@/features/mobile/mobile-sheet';
import {
  SidebarFrame,
  SidebarLabel,
  SidebarNav,
  SidebarRow,
  SidebarRowMain,
  SidebarScroll,
  SidebarSection,
  SidebarTop,
} from '@/features/sidebar';
import {host} from '@/lib/host';
import {scrollBehavior} from '@/lib/motion';
import {useIsMobile} from '@/lib/use-is-mobile';

import {activeGuideReference, guideExcerpt} from './code-guide-model';
import {useArtifacts} from './context';
import {
  type Artifact,
  type ArtifactAt,
  type ArtifactVersion,
  latest,
} from './model';
import {ArtifactIcon, IconButton, KindTag} from './parts';

import './code-guide.css';

type GuideVersion = Extract<ArtifactVersion, {kind: 'code-guide'}>;

interface Props {
  artifact: Artifact;
  at: ArtifactAt;
  version: GuideVersion;
  active: boolean;
  focused: boolean;
  sidebarHost: HTMLElement | null;
  onMove: (at: ArtifactAt) => void;
  onBack: () => void;
  onClose: () => void;
}

export function CodeGuideView(props: Props) {
  const {threadId} = useArtifacts();
  const [loaded, setLoaded] = useState<{
    threadId: string;
    callId: string;
    guide: CodeGuideSnapshot;
  } | null>(null);

  const [error, setError] = useState<{
    threadId: string;
    callId: string;
    message: string;
  } | null>(null);

  const callId = props.version.callId;
  useEffect(() => {
    if (!threadId) return;
    let live = true;
    host.getCodeGuide(threadId, callId).then(
      guide => live && setLoaded({threadId, callId, guide}),
      (err: Error) =>
        live && setError({threadId, callId, message: err.message}),
    );

    return () => {
      live = false;
    };
  }, [threadId, callId]);

  if (!threadId) return null;
  if (loaded?.threadId === threadId && loaded.callId === callId)
    return (
      <CodeGuideContent
        key={`${threadId}/${callId}`}
        {...props}
        guide={loaded.guide}
      />
    );
  const failure =
    error?.threadId === threadId && error.callId === callId
      ? error.message
      : null;

  return (
    <div className="absolute inset-0 flex flex-col bg-surface">
      <div className="flex justify-end p-2">
        <IconButton label="Close tab" onClick={props.onClose}>
          <XIcon size={15} />
        </IconButton>
      </div>
      <p
        role={failure ? 'alert' : 'status'}
        className="m-auto p-6 type-small text-muted-ink"
      >
        {failure
          ? `Could not load the saved guide: ${failure}`
          : 'Loading saved guide…'}
      </p>
    </div>
  );
}

function GuideReference({
  guide,
  index,
}: {
  guide: CodeGuideSnapshot;
  index: number;
}) {
  const excerpt = guideExcerpt(guide, index);
  if (!excerpt) return null;
  const {reference, file, firstLine, code} = excerpt;

  return (
    <>
      <aside
        className="code-guide-comment"
        aria-label={`Guidance for lines ${reference.startLine} to ${reference.endLine}`}
      >
        <div className="code-guide-comment-label">
          n8n Werk{' '}
          <span>
            · Lines {reference.startLine}–{reference.endLine}
          </span>
        </div>
        <Markdown text={reference.comment} />
      </aside>
      <div className="code-guide-filebar">
        <FileCode2Icon size={15} />
        <span className="code-guide-path" title={file.path}>
          {file.path}
        </span>
        <span
          className="code-guide-snapshot"
          title={`Saved ${new Date(guide.capturedAt).toLocaleString()}`}
        >
          Snapshot
        </span>
        <span className="code-guide-location">
          L{reference.startLine}–{reference.endLine}
        </span>
      </div>
      <div className="code-guide-source">
        <CodeViewer
          path={file.path}
          code={code}
          startLine={firstLine}
          scroll={false}
          highlight={reference}
        />
      </div>
    </>
  );
}

function CodeGuideContent({
  artifact,
  at,
  version,
  guide,
  active,
  focused,
  sidebarHost,
  onMove,
  onBack,
  onClose,
}: Props & {guide: CodeGuideSnapshot}) {
  const [index, setIndex] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const scrollRoot = useRef<HTMLDivElement>(null);
  const sections = useRef<Array<HTMLElement | null>>([]);
  const syncPosition = useCallback(() => {
    const container = scrollRoot.current;
    if (!container) return;
    const tops = sections.current.map(
      section => section?.getBoundingClientRect().top ?? Infinity,
    );

    setIndex(
      activeGuideReference(tops, container.getBoundingClientRect().top + 90),
    );
  }, []);

  useEffect(() => {
    const observer = new ResizeObserver(syncPosition);
    sections.current.forEach(section => section && observer.observe(section));

    return () => observer.disconnect();
  }, [syncPosition]);

  useEffect(() => {
    if (focused) root.current?.focus();
  }, [focused]);

  // Back first, like the other pages shown over the conversation, then the walkthrough to jump around in.
  const isMobile = useIsMobile();
  const [stepsOpen, setStepsOpen] = useState(false);

  const jumpToStep = (i: number) => {
    if (isMobile) setStepsOpen(false);
    sections.current[i]?.scrollIntoView({
      behavior: scrollBehavior(),
      block: 'start',
    });
  };

  const navigator = (
    <>
      {!isMobile && (
        <div className="shrink-0 px-2 pb-2">
          <SidebarNav onClick={onBack}>
            <ChevronLeftIcon size={14} />
            Back to chat
          </SidebarNav>
        </div>
      )}
      <SidebarScroll>
        <SidebarSection>Walkthrough</SidebarSection>
        {/* Rows like the thread list's: step number, title (up to two lines). */}
        <nav aria-label="Code references" className="flex flex-col gap-px">
          {guide.references.map((reference, i) => {
            const path = guide.files[reference.file]?.path;

            return (
              <SidebarRow
                key={i}
                active={i === index}
                className="h-auto min-h-[30px]"
              >
                <SidebarRowMain
                  className="items-start py-1.5"
                  aria-current={i === index ? 'step' : undefined}
                  title={`${reference.title}\n${path ?? ''}:${reference.startLine}`}
                  onClick={() => jumpToStep(i)}
                >
                  <span
                    className={cn(
                      'w-3 shrink-0 text-center type-caption tabular-nums',
                      i === index ? 'text-ink' : 'text-muted-soft',
                    )}
                  >
                    {i + 1}
                  </span>
                  <SidebarLabel className="line-clamp-2 whitespace-normal">
                    {reference.title}
                  </SidebarLabel>
                </SidebarRowMain>
              </SidebarRow>
            );
          })}
        </nav>
      </SidebarScroll>
    </>
  );

  return (
    <div
      ref={root}
      tabIndex={-1}
      role="tabpanel"
      aria-label={guide.title}
      className="code-guide absolute inset-0 flex outline-none"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          onBack();
        }
      }}
    >
      {!isMobile &&
        (sidebarHost ? (
          active &&
          createPortal(
            <SidebarFrame>
              <SidebarTop title={guide.title} />
              {navigator}
            </SidebarFrame>,
            sidebarHost,
          )
        ) : (
          <aside className="code-guide-sidebar">{navigator}</aside>
        ))}
      {isMobile && (
        <MobileSheet
          open={stepsOpen}
          onClose={() => setStepsOpen(false)}
          title={guide.title}
          subtitle={`${guide.references.length} walkthrough steps`}
        >
          <div className="flex min-h-0 flex-1 flex-col py-2">{navigator}</div>
        </MobileSheet>
      )}
      <div className="code-guide-main">
        <div className="code-guide-toolbar">
          {isMobile && (
            <IconButton label="Back to chat" onClick={onBack}>
              <ChevronLeftIcon size={16} />
            </IconButton>
          )}
          <ArtifactIcon kind="code-guide" className="shrink-0 text-muted-ink" />
          <span className="min-w-0 truncate type-small font-medium text-ink">
            {guide.title}
          </span>
          {!isMobile && <KindTag kind="code-guide" />}
          {isMobile && guide.references.length > 0 && (
            <button
              type="button"
              onClick={() => setStepsOpen(true)}
              className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-hairline bg-surface px-2 type-caption font-medium text-ink tabular-nums"
            >
              <ListIcon size={12} className="text-muted-ink" />
              {index + 1}/{guide.references.length}
            </button>
          )}
          {artifact.versions.length > 1 && (
            <select
              aria-label="Guide version"
              value={version.n}
              onChange={event => {
                const n = Number(event.target.value);
                onMove({
                  ...at,
                  n: n === latest(artifact).n ? null : n,
                  page: 0,
                });
              }}
              className="min-w-0 rounded border border-hairline bg-surface px-1 py-0.5 type-caption text-muted-ink"
            >
              {artifact.versions.map(v => (
                <option key={v.n} value={v.n}>
                  v{v.n}
                  {v === latest(artifact) ? ' · latest' : ''}
                </option>
              ))}
            </select>
          )}
          <span className="flex-1" />
          <IconButton label="Close tab" onClick={onClose}>
            <XIcon size={15} />
          </IconButton>
        </div>
        <div
          className="code-guide-scroll"
          ref={scrollRoot}
          onScroll={syncPosition}
          aria-label="Code walkthrough"
        >
          <header className="code-guide-intro">
            <div className="code-guide-eyebrow">
              {guide.question ? 'Your question' : 'Code guide'}
            </div>
            <h1>{guide.question ?? guide.title}</h1>
            {guide.summary && <p>{guide.summary}</p>}
          </header>
          {guide.references.map((reference, i) => (
            <section
              className="code-guide-section"
              key={i}
              ref={element => {
                sections.current[i] = element;
              }}
              aria-label={reference.title}
            >
              <div className="code-guide-chapter">
                <h2>{reference.title}</h2>
                <span>
                  Reference {i + 1} of {guide.references.length}
                </span>
              </div>
              <GuideReference guide={guide} index={i} />
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
