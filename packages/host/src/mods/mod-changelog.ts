const MAX_LENGTH = 4_000;

/** A changelog's entries above the one of a version, or nothing when it has none for that version. */
export function changelogSince(text: string, version: string): string | null {
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  const headings = lines.flatMap((line, at) => {
    const found = /^##\s+\[?v?(\d+\.\d+\.\d+[^\]\s]*)\]?/.exec(line);

    return found ? [{at, version: found[1]!}] : [];
  });

  const installed = headings.find(
    heading => heading.version === version.replace(/^v/, ''),
  );

  const first = headings[0];
  if (!installed || !first || installed === first) return null;
  const news = lines.slice(first.at, installed.at).join('\n').trim();

  return news.length > MAX_LENGTH ? `${news.slice(0, MAX_LENGTH)}…` : news;
}
