import {cn} from '@/lib/utils';

// Monochrome SVGs from models.dev (scripts/update-provider-logos.mjs), bundled so they show offline.
const LOGOS = import.meta.glob<string>('../../assets/provider-logos/*.svg', {
  eager: true,
  query: '?url&no-inline',
  import: 'default',
});

const logoUrl = (providerId: string) =>
  LOGOS[`../../assets/provider-logos/${providerId}.svg`];

/** A provider's logo in a small tile, tinted with the theme's ink; its initial when there's no logo. */
export function ProviderAvatar({
  providerId,
  name,
  size = 28,
  className,
}: {
  providerId: string;
  name: string;
  size?: number;
  className?: string;
}) {
  const url = logoUrl(providerId);
  // Used as a mask, so the SVG only lends its shape and takes the theme's colour.
  const mask = url && `url("${url}") center / contain no-repeat`;

  return (
    <span
      aria-hidden
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-(--radius-control) border border-hairline-soft bg-surface text-ink',
        className,
      )}
      style={{width: size, height: size}}
    >
      {mask ? (
        <span
          className="bg-current"
          style={{
            width: size * 0.6,
            height: size * 0.6,
            mask,
            WebkitMask: mask,
          }}
        />
      ) : (
        <span className="font-semibold" style={{fontSize: size * 0.45}}>
          {name.trim().slice(0, 1).toUpperCase() || '?'}
        </span>
      )}
    </span>
  );
}
