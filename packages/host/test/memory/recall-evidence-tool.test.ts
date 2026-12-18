import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  extractQueryCenteredExcerpt,
  selectDiverseEvents,
} from '../../src/memory/recall-evidence-tool';

describe('extractQueryCenteredExcerpt', () => {
  it('returns the full body when within maxChars', () => {
    const body = 'Short message with AWS EC2 $0.11/hr for 500 instances.';
    assert.equal(extractQueryCenteredExcerpt(body, ['AWS EC2'], 200), body);
  });

  it('centers on late-appearing query matches instead of prefix clipping', () => {
    const filler = 'Introductory discussion about project planning. '.repeat(
      40,
    );

    const target =
      'Pricing table: AWS EC2 is $0.11/hour and for 500 instances the hourly fleet cost is $55.00.';

    const trailing = ' Follow-up notes about deployment. '.repeat(20);
    const body = `${filler}${target}${trailing}`;

    const excerpt = extractQueryCenteredExcerpt(
      body,
      ['AWS EC2 cost', '500 instances'],
      600,
    );

    assert.ok(
      excerpt.length <= 620,
      `expected <= 620 chars, got ${excerpt.length}`,
    );

    assert.ok(
      excerpt.includes('$0.11/hour'),
      'should preserve late pricing figure',
    );

    assert.ok(
      excerpt.includes('500 instances'),
      'should preserve instance count',
    );

    assert.ok(excerpt.includes('…'), 'should indicate elided middle');
  });
});

describe('selectDiverseEvents', () => {
  const mkRow = (id: string, container_id: string, occurred_at: number) => ({
    id,
    container_id,
    occurred_at,
    seq: occurred_at,
  });

  it('caps per-container hits in lookup mode so one chatty thread does not crowd out others', () => {
    const rows = [
      mkRow('a1', 't1', 100),
      mkRow('a2', 't1', 99),
      mkRow('a3', 't1', 98),
      mkRow('a4', 't1', 97),
      mkRow('a5', 't1', 96),
      mkRow('b1', 't2', 95),
      mkRow('c1', 't3', 94),
    ];

    const selected = selectDiverseEvents(rows, 5, 'lookup');
    const containers = new Set(selected.map(r => r.container_id));

    assert.equal(selected.length, 5);
    assert.ok(containers.has('t1'));
    assert.ok(containers.has('t2'));
    assert.ok(containers.has('t3'));
  });

  it('stratifies across the full chronological range for timeline/summary intents', () => {
    const rows = Array.from({length: 20}, (_, i) =>
      mkRow(`e${i}`, `session-${i}`, (i + 1) * 1000),
    );

    const selected = selectDiverseEvents(rows, 5, 'timeline');

    assert.equal(selected.length, 5);
    assert.equal(selected[0]!.container_id, 'session-0');
    assert.equal(selected[4]!.container_id, 'session-19');
    assert.ok(
      selected.some(
        r => r.container_id === 'session-9' || r.container_id === 'session-10',
      ),
      'should include mid-timeline session',
    );
  });

  it('preserves chronological order for timeline when overflow rows are included', () => {
    const rows = [
      mkRow('a1', 't1', 100),
      mkRow('a2', 't1', 200),
      mkRow('a3', 't1', 300),
      mkRow('b1', 't2', 400),
    ];

    const selected = selectDiverseEvents(rows, 4, 'timeline');
    assert.deepEqual(
      selected.map(r => r.occurred_at),
      [100, 200, 300, 400],
    );
  });

  it('preserves newest-first order for update_check when overflow rows are included', () => {
    const rows = [
      mkRow('a1', 't1', 500),
      mkRow('a2', 't1', 400),
      mkRow('a3', 't1', 300),
      mkRow('a4', 't1', 200),
      mkRow('b1', 't2', 100),
    ];

    const selected = selectDiverseEvents(rows, 5, 'update_check');
    assert.deepEqual(
      selected.map(r => r.occurred_at),
      [500, 400, 300, 200, 100],
    );
  });
});
