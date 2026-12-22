import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {ThreadIssueLink} from '@n8n-werk/protocol/host-api/types';

import {
  couldReplace,
  issueIdsIn,
  nextLink,
  parseIssueRef,
} from '../src/issues/issue-link';

const teams = new Set(['CET', 'ENG']);

describe('issueIdsIn', () => {
  it('finds IDs in branch names case-insensitively, uppercased', () => {
    assert.deepEqual(issueIdsIn('flo/cet-1296-tool-node-step', teams), [
      'CET-1296',
    ]);

    assert.deepEqual(issueIdsIn('feature_eng-7', teams), ['ENG-7']);
  });

  it('finds IDs in Linear links, in order of appearance and each once', () => {
    const text =
      'See https://linear.app/n8n/issue/CET-1296/tool-node-step, then ENG-12 and cet-1296 again.';

    assert.deepEqual(issueIdsIn(text, teams), ['CET-1296', 'ENG-12']);
  });

  it('only counts the given team keys', () => {
    assert.deepEqual(issueIdsIn('UTF-8 and ISO-8601 dates, ABC-1', teams), []);
    assert.deepEqual(issueIdsIn('UTF-8', new Set(['UTF'])), ['UTF-8']);
  });

  it('needs the ID to stand on its own', () => {
    assert.deepEqual(issueIdsIn('abcet-12 cet-12x x9cet-3', teams), []);
    assert.deepEqual(issueIdsIn('(CET-12).', teams), ['CET-12']);
  });
});

describe('parseIssueRef', () => {
  it('reads IDs and Linear links', () => {
    assert.equal(parseIssueRef(' cet-1296 '), 'CET-1296');
    assert.equal(
      parseIssueRef('https://linear.app/n8n/issue/CET-1296/tool-node-step'),
      'CET-1296',
    );

    assert.equal(parseIssueRef('linear.app/n8n/issue/eng-3'), 'ENG-3');
  });

  it('rejects anything else', () => {
    assert.equal(parseIssueRef('CET'), null);
    assert.equal(parseIssueRef('see CET-1'), null);
    assert.equal(parseIssueRef('https://example.com/issue/CET-1'), null);
    assert.equal(parseIssueRef('https://linear.app/n8n/project/CET-1'), null);
  });
});

describe('nextLink', () => {
  const link = (
    source: ThreadIssueLink['source'],
    id: string | null = 'CET-1',
  ): ThreadIssueLink => ({id, source});

  it('links from the highest source that found one', () => {
    assert.deepEqual(nextLink(undefined, {message: 'CET-3', pr: 'CET-2'}), {
      id: 'CET-2',
      source: 'pr',
    });

    assert.equal(nextLink(undefined, {}), undefined);
  });

  it('replaces only links from lower sources', () => {
    assert.deepEqual(nextLink(link('message'), {branch: 'CET-2'}), {
      id: 'CET-2',
      source: 'branch',
    });

    const branch = link('branch');
    assert.equal(nextLink(branch, {pr: 'CET-2', message: 'CET-3'}), branch);
    assert.deepEqual(nextLink(branch, {branch: 'CET-2'}), {
      id: 'CET-2',
      source: 'branch',
    });

    assert.equal(nextLink(branch, {branch: branch.id!}), branch);

    const start = link('start');
    assert.equal(nextLink(start, {branch: 'CET-2'}), start);
  });

  it('never replaces what the user set, an unlinking included', () => {
    const user = link('user');
    const unlinked = link('user', null);
    const all = {
      start: 'CET-2',
      branch: 'CET-3',
      pr: 'CET-4',
      message: 'CET-5',
    };

    assert.equal(nextLink(user, all), user);
    assert.equal(nextLink(unlinked, all), unlinked);
  });

  it('keeps the same link object when nothing changes', () => {
    const current = link('pr');
    assert.equal(nextLink(current, {}), current);
  });
});

describe('couldReplace', () => {
  it('tells whether a source outranks the current link', () => {
    assert.equal(couldReplace(undefined, 'message'), true);
    assert.equal(couldReplace({id: 'CET-1', source: 'pr'}, 'branch'), true);
    assert.equal(couldReplace({id: 'CET-1', source: 'pr'}, 'pr'), true);
    assert.equal(
      couldReplace({id: 'CET-1', source: 'message'}, 'message'),
      false,
    );

    assert.equal(couldReplace({id: null, source: 'user'}, 'start'), false);
  });
});
