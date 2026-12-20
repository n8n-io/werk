import {
  ARTIFACT_KIND_LABEL,
  type ArtifactKind,
} from '@n8n-werk/protocol/host-api/artifacts';
import {
  DESKTOP_HEIGHT,
  DESKTOP_WIDTH,
} from '@n8n-werk/protocol/host-api/preview';
import {cn} from 'cn';
import {
  AppWindowIcon,
  FileCode2Icon,
  FileTextIcon,
  FolderTreeIcon,
  GlobeIcon,
  SquareTerminalIcon,
} from 'lucide-react';
import {type ReactNode, useEffect, useRef, useState} from 'react';

import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';

/** A page the agent showed (a canvas or a built prototype), a project file the user opened, a browser tab or a command's output. */
export function ArtifactIcon({
  kind,
  size = 14,
  className,
}: {
  kind: ArtifactKind;
  size?: number;
  className?: string;
}) {
  const Icon =
    kind === 'code-guide'
      ? FileCode2Icon
      : kind === 'file'
        ? FileTextIcon
        : kind === 'browser'
          ? GlobeIcon
          : kind === 'explorer'
            ? FolderTreeIcon
            : kind === 'command'
              ? SquareTerminalIcon
              : AppWindowIcon;

  return (
    <Icon
      size={size}
      aria-label={ARTIFACT_KIND_LABEL[kind]}
      className={cn('shrink-0', className)}
    />
  );
}

/** The artifact's kind by name, e.g. "Page", so users know what they're looking at. */
export function KindTag({
  kind,
  className,
}: {
  kind: ArtifactKind;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'shrink-0 rounded-full border border-hairline-soft px-1.5 type-caption leading-5 text-muted-ink',
        className,
      )}
    >
      {ARTIFACT_KIND_LABEL[kind]}
    </span>
  );
}

export const pillClass =
  'shrink-0 cursor-pointer rounded-full border border-hairline-soft bg-surface px-2 type-caption leading-5 text-ink transition-colors hover:bg-[linear-gradient(var(--color-floor-hover),var(--color-floor-hover))]';
const iconButtonClass =
  'inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-ink hover:bg-floor-hover hover:text-ink';

export function IconButton({
  label,
  onClick,
  disabled,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            disabled={disabled}
            className={cn(
              iconButtonClass,
              disabled &&
                'cursor-default opacity-35 hover:bg-transparent hover:text-muted-ink',
              className,
            )}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A page as it first renders, captured once; when no thumbnail image is available (e.g. a remote host without an
 * offscreen renderer) and `pageSrc` is given, falls back to a scaled, non-interactive sandboxed frame of the page.
 */
export function Thumb({
  src,
  pageSrc,
  label,
  width,
  className,
}: {
  src: string;
  pageSrc?: string;
  label: string;
  width?: number;
  className?: string;
}) {
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading');
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxWidth, setBoxWidth] = useState(0);
  const pageWidth = width ?? DESKTOP_WIDTH;
  const fallbackFrame = state === 'failed' && Boolean(pageSrc);

  useEffect(() => {
    if (!fallbackFrame) return;
    const el = boxRef.current;
    if (!el) return;
    const update = () => setBoxWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);

    return () => ro.disconnect();
  }, [fallbackFrame]);

  return (
    <div
      ref={boxRef}
      className={cn(
        'relative overflow-hidden rounded-[8px] border border-hairline-soft bg-surface',
        className,
      )}
      style={{aspectRatio: `${pageWidth} / ${DESKTOP_HEIGHT}`}}
    >
      {state !== 'ok' && !fallbackFrame && (
        <div
          className={cn(
            'absolute inset-0 flex items-center justify-center bg-surface-soft p-2 text-center type-caption text-muted-soft',
            state === 'loading' && 'animate-pulse',
          )}
        >
          {state === 'failed' ? label : null}
        </div>
      )}
      {fallbackFrame && pageSrc && boxWidth > 0 ? (
        <iframe
          src={pageSrc}
          title={label}
          sandbox="allow-scripts"
          loading="lazy"
          tabIndex={-1}
          aria-hidden="true"
          className="pointer-events-none block origin-top-left border-0 bg-surface"
          style={{
            width: pageWidth,
            height: DESKTOP_HEIGHT,
            transform: `scale(${boxWidth / pageWidth})`,
          }}
        />
      ) : (
        <img
          src={src}
          alt={label}
          draggable={false}
          onLoad={() => setState('ok')}
          onError={() => setState('failed')}
          className={cn(
            'block size-full object-cover object-top-left',
            state !== 'ok' && 'opacity-0',
          )}
        />
      )}
    </div>
  );
}
