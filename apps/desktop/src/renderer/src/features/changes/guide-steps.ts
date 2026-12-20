import type {ReviewGuideStep} from '@n8n-werk/protocol/host-api/review';

/** The same reading order in the guide and its sidebar, including files changed since generation. */
export function guideSteps(
  guide: ReviewGuideStep[],
  paths: string[],
): ReviewGuideStep[] {
  const changed = new Set(paths);
  const steps = guide
    .map(s => ({...s, files: s.files.filter(f => changed.has(f.path))}))
    .filter(s => s.files.length > 0);

  const placed = new Set(steps.flatMap(s => s.files.map(f => f.path)));
  const unplaced = paths.filter(p => !placed.has(p));

  if (unplaced.length)
    steps.push({
      id: 'new-since',
      title: 'Changed since the guide was made',
      why: 'These files weren’t part of the change when the guide was made.',
      supporting: true,
      files: unplaced.map(path => ({path, note: ''})),
    });

  return steps;
}
