const MAX_PAGE_BYTES = 3_000_000;
const MAX_ICON_BYTES = 200_000;
const TIMEOUT_MS = 8_000;

/**
 * The site behind an MCP endpoint: `mcp.posthog.com` → `posthog.com`. Endpoints rarely serve icons
 * themselves, and many answer every path with 401.
 */
export function siteOf(url: string): string | undefined {
  let host: string;

  try {
    host = new URL(url).hostname;
  } catch {
    return undefined;
  }

  if (/^[\d.]+$/.test(host) || host === 'localhost' || !host.includes('.'))
    return undefined;
  const labels = host.split('.');
  // Second-level registries like co.uk or com.au keep one more label.
  const keep =
    labels.length > 2 &&
    labels.at(-1)!.length === 2 &&
    labels.at(-2)!.length <= 3
      ? 3
      : 2;

  return labels.slice(-keep).join('.');
}

export interface McpServerIcon {
  src: string;
  mimeType?: string;
  sizes?: readonly string[];
  theme?: 'light' | 'dark';
}

const DATA_IMAGE_RE = /^data:image\/[a-z0-9.+-]+(?:;[a-z0-9.=+-]+)*,/i;
const MAX_DATA_URL_CHARS = Math.ceil(MAX_ICON_BYTES * 1.4);

function isSafeImageDataUrl(src: string): boolean {
  return src.length <= MAX_DATA_URL_CHARS && DATA_IMAGE_RE.test(src);
}

const PRIVATE_HOST_SUFFIXES = ['.localhost', '.local', '.internal'];

/** Public HTTPS URL only: blocks cleartext HTTP, loopback, IP literals, and internal hostnames (SSRF-safe). */
function isPublicHttpsUrl(src: string): boolean {
  try {
    const {protocol, hostname} = new URL(src);
    if (protocol !== 'https:') return false;
    const host = hostname.toLowerCase();

    if (
      !host ||
      !host.includes('.') ||
      host === 'localhost' ||
      /^[\d.]+$/.test(host) ||
      host.includes(':') ||
      host.startsWith('[') ||
      PRIVATE_HOST_SUFFIXES.some(suffix => host.endsWith(suffix))
    ) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

/** Picks usable icon srcs from an MCP server's declared `serverInfo.icons`, ordered best-first. */
export function pickServerIcons(
  icons: readonly McpServerIcon[] | undefined,
): string[] {
  if (!icons?.length) return [];

  const candidates = icons.flatMap(icon => {
    const src = icon.src?.trim();
    if (!src || (!isSafeImageDataUrl(src) && !isPublicHttpsUrl(src))) return [];

    const svg =
      icon.mimeType === 'image/svg+xml' ||
      /^data:image\/svg\+xml/i.test(src) ||
      /\.svg(\?|$)/i.test(src);

    const sizes = (icon.sizes ?? []).flatMap(s =>
      s.toLowerCase() === 'any'
        ? [128]
        : s.split(/\s+/).map(part => Number.parseInt(part, 10) || 0),
    );

    const size = Math.max(0, ...sizes);
    let score = 0;
    if (svg) score = 3;
    else if (size >= 64 && size <= 256) score = 2;
    else if (size >= 32) score = 1;
    // Prefer unthemed or light icons, which sit cleanly on our light logo tiles.
    const themeRank = icon.theme === 'dark' ? 0 : 1;

    return [{src, score, themeRank, size}];
  });

  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      b.themeRank - a.themeRank ||
      Math.abs(a.size - 128) - Math.abs(b.size - 128),
  );

  return [...new Set(candidates.map(c => c.src))];
}

/** Finds and caches a logo for each site or icon URL, as a data URL a renderer can show without loading remote images. */
export class IconFinder {
  private readonly icons = new Map<string, string | null>();
  private readonly finding = new Set<string>();

  constructor(
    private readonly onFound: () => void,
    private readonly fetchFn?: typeof fetch,
  ) {}

  /** The site's icon if it's known; otherwise starts looking and calls `onFound` once there's one. */
  get(url: string): string | undefined {
    const site = siteOf(url);
    if (!site) return undefined;
    if (this.icons.has(site)) return this.icons.get(site) ?? undefined;

    if (!this.finding.has(site)) {
      this.finding.add(site);
      void findIcon(site, this.fetchFn ?? fetch)
        .catch(() => null)
        .then(icon => {
          this.icons.set(site, icon);
          this.finding.delete(site);
          if (icon) this.onFound();
        });
    }

    return undefined;
  }

  /**
   * Resolves the first usable icon from a prioritized list of srcs (safe `data:image/` URIs
   * return immediately; public `https:` URLs are fetched in order and cached).
   */
  getImages(srcs: readonly string[]): string | undefined {
    const usable = srcs
      .map(s => s.trim())
      .filter(s => isSafeImageDataUrl(s) || isPublicHttpsUrl(s));

    const first = usable[0];
    if (!first) return undefined;
    // If the top candidate is already a safe data URI, return it synchronously.
    if (isSafeImageDataUrl(first)) return first;

    const key = `imgs:${usable.join('\n')}`;
    if (this.icons.has(key)) return this.icons.get(key) ?? undefined;

    if (!this.finding.has(key)) {
      this.finding.add(key);
      void findFirstImage(usable, this.fetchFn ?? fetch)
        .catch(() => null)
        .then(icon => {
          this.icons.set(key, icon);
          this.finding.delete(key);
          if (icon) this.onFound();
        });
    }

    return undefined;
  }
}

async function findFirstImage(
  candidates: readonly string[],
  fetchFn: typeof fetch,
): Promise<string | null> {
  for (const candidate of candidates) {
    if (isSafeImageDataUrl(candidate)) return candidate;
    if (!isPublicHttpsUrl(candidate)) continue;
    const icon = await fetchImage(candidate, fetchFn).catch(() => null);
    if (icon) return icon;
  }

  return null;
}

async function findIcon(
  site: string,
  fetchFn: typeof fetch,
): Promise<string | null> {
  const home = `https://${site}/`;
  const page = await fetchPage(home, fetchFn).catch(() => ({
    html: '',
    url: home,
  }));

  const safePageUrl = isPublicHttpsUrl(page.url) ? page.url : home;
  const finalFavicon = new URL('/favicon.ico', safePageUrl).href;
  const homeFavicon = new URL('/favicon.ico', home).href;
  const candidates = [
    ...new Set([
      ...iconLinks(page.html, safePageUrl),
      finalFavicon,
      ...(homeFavicon !== finalFavicon ? [homeFavicon] : []),
    ]),
  ];

  return findFirstImage(candidates, fetchFn);
}

/** Icons a page declares, best first: large touch icons, then SVG, then the rest by size. */
export function iconLinks(html: string, base: string): string[] {
  const links = [...html.matchAll(/<link\b[^>]*>/gi)].flatMap(([tag]) => {
    const rel = attr(tag, 'rel')?.toLowerCase() ?? '';
    const href = attr(tag, 'href');
    if (
      !href ||
      !/\b(icon|apple-touch-icon)\b/.test(rel) ||
      /mask-icon/.test(rel)
    )
      return [];
    let url: string;

    try {
      url = new URL(href, base).href;
    } catch {
      return [];
    }

    const size = Math.max(
      0,
      ...(attr(tag, 'sizes') ?? '')
        .split(/\s+/)
        .map(s => Number.parseInt(s, 10) || 0),
    );

    const svg =
      attr(tag, 'type') === 'image/svg+xml' || /\.svg(\?|$)/i.test(href);

    const touch = rel.includes('apple-touch-icon');
    // Big enough to look sharp at 36px on a retina screen, without fetching a huge file.
    const score =
      touch && size >= 64 && size <= 256 ? 3 : svg ? 2 : size >= 32 ? 1 : 0;

    return [{url, score, size}];
  });

  links.sort(
    (a, b) =>
      b.score - a.score || Math.abs(a.size - 128) - Math.abs(b.size - 128),
  );

  return links.map(l => l.url);
}

function attr(tag: string, name: string): string | undefined {
  const match = tag.match(
    new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'),
  );

  return match ? (match[1] ?? match[2] ?? match[3]) : undefined;
}

async function fetchPage(
  url: string,
  fetchFn: typeof fetch,
): Promise<{html: string; url: string}> {
  const res = await fetchFn(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: 'follow',
    credentials: 'omit',
  });

  const finalUrl = res.url || url;
  if (!res.ok || !res.headers.get('content-type')?.includes('html'))
    return {html: '', url: finalUrl};
  const body = await readLimited(res, MAX_PAGE_BYTES, true);

  return {html: body ? new TextDecoder().decode(body) : '', url: finalUrl};
}

async function fetchImage(
  url: string,
  fetchFn: typeof fetch,
): Promise<string | null> {
  const res = await fetchFn(url, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: 'follow',
    credentials: 'omit',
  });

  const type = res.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
  if (!res.ok || !type.startsWith('image/')) return null;
  const body = await readLimited(res, MAX_ICON_BYTES);

  return body && body.length > 0
    ? `data:${type};base64,${Buffer.from(body).toString('base64')}`
    : null;
}

/** The body, or null past `max` bytes; with `truncate`, the first `max` bytes (a cut-off page still holds its <head>). */
async function readLimited(
  res: Response,
  max: number,
  truncate = false,
): Promise<Uint8Array | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const {done, value} = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;

    if (total > max) {
      await reader.cancel();
      if (!truncate) return null;
      break;
    }
  }

  return Buffer.concat(chunks);
}
