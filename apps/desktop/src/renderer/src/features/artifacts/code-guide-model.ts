import type {CodeGuideSnapshot} from '@n8n-werk/protocol/host-api/code-guide';

/** Keep a little source context without changing the saved line numbers. */
export function guideExcerpt(guide: CodeGuideSnapshot, index: number) {
  const reference = guide.references[index];
  const file = reference && guide.files[reference.file];
  if (!reference || !file) return null;
  const firstLine = Math.max(1, reference.startLine - 2);

  return {
    reference,
    file,
    firstLine,
    code: file.text
      .split('\n')
      .slice(firstLine - 1, reference.endLine + 2)
      .join('\n'),
  };
}

/** The last section to pass the reading line owns the navigator selection. */
export function activeGuideReference(
  tops: readonly number[],
  readingLine: number,
): number {
  let active = 0;
  tops.forEach((top, index) => {
    if (top <= readingLine) active = index;
  });

  return active;
}
