import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {
  ModArtifactContribution,
  ModUiSnapshot,
} from '@n8n-werk/protocol/host-api/mods';

import {
  artifactMatchesFile,
  fileBasename,
  findModArtifactsForFile,
  matchModArtifactForFile,
} from '../src/renderer/src/features/mods/mod-file-match.ts';

function makeArtifact(
  overrides: Partial<ModArtifactContribution>,
): ModArtifactContribution {
  return {
    id: 'viewer',
    modId: 'cad-mod',
    modName: '3D Builds',
    title: '3D Builds',
    mode: 'html',
    when: 'always',
    ...overrides,
  };
}

test('matches extensions, exact filenames, wildcards, and path globs case-insensitively', () => {
  const viewer = makeArtifact({
    filePatterns: [
      '.gltf',
      '.step',
      'spine.yaml',
      '*.kicad_pcb',
      'cad/**/*.json',
    ],
  });

  assert.equal(artifactMatchesFile(viewer, '/proj/models/drone.GLTF'), true);
  assert.equal(artifactMatchesFile(viewer, 'C:\\proj\\ASM-001.step'), true);
  assert.equal(artifactMatchesFile(viewer, '/proj/cad/spine.yaml'), true);
  assert.equal(artifactMatchesFile(viewer, '/proj/pcb/board.kicad_pcb'), true);
  assert.equal(artifactMatchesFile(viewer, '/proj/cad/meta/bom.json'), true);
  assert.equal(artifactMatchesFile(viewer, '/proj/cad/bom.json'), true);

  // Non-matches
  assert.equal(artifactMatchesFile(viewer, '/proj/.gltf'), false);
  assert.equal(artifactMatchesFile(viewer, '/proj/src/index.ts'), false);
  assert.equal(artifactMatchesFile(viewer, '/proj/other/bom.json'), false);
});

test('extracts basename cleanly across POSIX and Windows paths', () => {
  assert.equal(fileBasename('/Users/dev/drone/root.gltf'), 'root.gltf');
  assert.equal(fileBasename('C:\\work\\parts\\arm.step'), 'arm.step');
  assert.equal(fileBasename('spine.yaml'), 'spine.yaml');
});

test('respects workspace scoping, when guards, order, and pattern specificity', () => {
  const genericYaml = makeArtifact({
    id: 'yaml-view',
    modId: 'yaml-mod',
    title: 'YAML Viewer',
    filePatterns: ['.yaml'],
  });

  const spineViewer = makeArtifact({
    id: 'spine-view',
    modId: 'cad-mod',
    title: '3D Builds',
    filePatterns: ['spine.yaml', '.step'],
  });

  const gitOnly = makeArtifact({
    id: 'git-step',
    modId: 'git-mod',
    title: 'Git STEP',
    when: 'git',
    order: 1,
    filePatterns: ['.step'],
  });

  const snapshot: Pick<ModUiSnapshot, 'artifacts' | 'enabledWorkspaces'> = {
    artifacts: [genericYaml, spineViewer, gitOnly],
    enabledWorkspaces: {
      'cad-mod': ['ws-1'],
    },
  };

  // Exact filename (spine.yaml) beats extension (.yaml) when orders tie
  const spineMatch = matchModArtifactForFile(snapshot, '/a/cad/spine.yaml', {
    workspaceId: 'ws-1',
  });

  assert.equal(spineMatch?.id, 'spine-view');

  // Outside ws-1, cad-mod is disabled so yaml-mod wins
  const otherWsMatch = matchModArtifactForFile(snapshot, '/a/cad/spine.yaml', {
    workspaceId: 'ws-2',
  });

  assert.equal(otherWsMatch?.id, 'yaml-view');

  // Explicit lower order wins when git is available, but skips when hasGit=false
  const stepWithGit = matchModArtifactForFile(snapshot, '/a/part.step', {
    workspaceId: 'ws-1',
    hasGit: true,
  });

  assert.equal(stepWithGit?.id, 'git-step');

  const stepWithoutGit = findModArtifactsForFile(snapshot, '/a/part.step', {
    workspaceId: 'ws-1',
    hasGit: false,
  });

  assert.deepEqual(
    stepWithoutGit.map(a => a.id),
    ['spine-view'],
  );
});

test('bounds pathological wildcard patterns without catastrophic backtracking', () => {
  const pathological = makeArtifact({
    filePatterns: ['*a*a*a*a*a*a*a*a*a*a*b', 'a/**/b/**/c/**/d/**/e.step'],
  });

  const longName = `/proj/${'a'.repeat(200)}`;

  const start = performance.now();
  assert.equal(artifactMatchesFile(pathological, longName), false);
  const elapsedMs = performance.now() - start;

  assert.ok(
    elapsedMs < 100,
    `expected bounded match time (<100ms), took ${elapsedMs.toFixed(1)}ms`,
  );
});

test('ranks exact path > exact filename > path wildcard > filename wildcard > extension', () => {
  const extViewer = makeArtifact({
    id: 'ext',
    modId: 'm1',
    filePatterns: ['.yaml'],
  });

  const wildcardViewer = makeArtifact({
    id: 'wildcard',
    modId: 'm2',
    filePatterns: ['*.yaml'],
  });

  const pathWildcardViewer = makeArtifact({
    id: 'path-wildcard',
    modId: 'm3',
    filePatterns: ['cad/*.yaml'],
  });

  const exactFileViewer = makeArtifact({
    id: 'exact-file',
    modId: 'm4',
    filePatterns: ['spine.yaml'],
  });

  const exactPathViewer = makeArtifact({
    id: 'exact-path',
    modId: 'm5',
    filePatterns: ['cad/spine.yaml'],
  });

  // Register generic viewers before specific ones with the same default order.
  const snapshot: Pick<ModUiSnapshot, 'artifacts' | 'enabledWorkspaces'> = {
    artifacts: [
      extViewer,
      wildcardViewer,
      pathWildcardViewer,
      exactFileViewer,
      exactPathViewer,
    ],
  };

  assert.deepEqual(
    findModArtifactsForFile(snapshot, '/proj/cad/spine.yaml').map(a => a.id),
    ['exact-path', 'exact-file', 'path-wildcard', 'wildcard', 'ext'],
  );

  // Specifically verify a folder wildcard beats a generic filename wildcard.
  assert.equal(
    matchModArtifactForFile(
      {artifacts: [wildcardViewer, pathWildcardViewer]},
      '/proj/cad/spine.yaml',
    )?.id,
    'path-wildcard',
  );
});
