import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {MessageIntent} from '@n8n-werk/protocol';

import {parseBoardStageMessage} from '../src/renderer/src/features/transcript/parse-board-stage-message';

describe('parseBoardStageMessage', () => {
  it('names the mod that sent the task, and keeps its words apart from ours', () => {
    const intent: MessageIntent = {
      kind: 'board',
      stageId: 'draft',
      stageName: 'Draft',
      userPrompt: 'Reset a password',
      sentBy: 'Issue intake',
    };

    const text = [
      'Reset a password',
      '[Board state]\nCurrent: Draft (working)\nStages:\n- Draft [current] (bots: none)\n[/Board state]',
      'The task above was sent by the mod "Issue intake". The user did not type it.',
      'Draft a reply.',
    ].join('\n\n');

    const info = parseBoardStageMessage(text, intent)!;
    assert.equal(info.userPrompt, 'Reset a password');
    assert.equal(info.sentBy, 'Issue intake');
    assert.match(info.prompt, /^The task above was sent by the mod/);
    assert.match(info.prompt, /Draft a reply\.$/);

    // Sent back before the agent had read it: the task comes along, and so does who sent it.
    const again = parseBoardStageMessage(
      'Reset a password\n\n[Board: sent back from Send to Draft]\nReason: Too long.\n\nDraft a reply.',
      {...intent, sentBack: true, fromStageName: 'Send', reason: 'Too long.'},
    )!;

    assert.equal(again.sentBy, 'Issue intake');
    assert.equal(again.reason, 'Too long.');
  });

  it('parses a board move with structured intent', () => {
    const intent: MessageIntent = {
      kind: 'board',
      stageId: 'build',
      stageName: 'Build',
      fromStageName: 'Plan',
    };

    assert.deepEqual(
      parseBoardStageMessage(
        '[Board: moved to Build]\n\nImplement the plan in this worktree.',
        intent,
      ),
      {
        stageName: 'Build',
        fromStageName: 'Plan',
        sentBack: false,
        reason: undefined,
        prompt: 'Implement the plan in this worktree.',
      },
    );
  });

  it('strips multi-line send-back reasons cleanly with intent and stage prompt', () => {
    const reason = 'Two issues:\n- bug 1\n- bug 2';
    const intent: MessageIntent = {
      kind: 'board',
      stageId: 'build',
      stageName: 'Build',
      fromStageName: 'Review',
      sentBack: true,
      reason,
    };

    assert.deepEqual(
      parseBoardStageMessage(
        `[Board: sent back from Review to Build]\nReason: ${reason}\n\nImplement the plan.`,
        intent,
      ),
      {
        stageName: 'Build',
        fromStageName: 'Review',
        sentBack: true,
        reason,
        prompt: 'Implement the plan.',
      },
    );
  });

  it('does not leave a phantom prompt when multi-line send-back has no stage prompt', () => {
    const reason = 'Two issues:\n- bug 1\n- bug 2';
    const intent: MessageIntent = {
      kind: 'board',
      stageId: 'build',
      stageName: 'Build',
      fromStageName: 'Review',
      sentBack: true,
      reason,
    };

    assert.deepEqual(
      parseBoardStageMessage(
        `[Board: sent back from Review to Build]\nReason: ${reason}`,
        intent,
      ),
      {
        stageName: 'Build',
        fromStageName: 'Review',
        sentBack: true,
        reason,
        prompt: '',
      },
    );
  });

  it('strips multi-line send-back reasons containing blank lines when intent provides reason', () => {
    const reason = 'First paragraph.\n\nSecond paragraph.';
    const intent: MessageIntent = {
      kind: 'board',
      stageId: 'build',
      stageName: 'Build',
      fromStageName: 'Review',
      sentBack: true,
      reason,
    };

    assert.deepEqual(
      parseBoardStageMessage(
        `[Board: sent back from Review to Build]\nReason: ${reason}\n\nImplement the plan.`,
        intent,
      ),
      {
        stageName: 'Build',
        fromStageName: 'Review',
        sentBack: true,
        reason,
        prompt: 'Implement the plan.',
      },
    );
  });

  it('preserves multi-line legacy send-back reasons without intent', () => {
    assert.deepEqual(
      parseBoardStageMessage(
        '[Board: sent back from Review to Build]\nReason: Two issues:\n- bug 1\n- bug 2\n\nImplement the plan.',
      ),
      {
        stageName: 'Build',
        fromStageName: 'Review',
        sentBack: true,
        reason: 'Two issues:\n- bug 1\n- bug 2',
        prompt: 'Implement the plan.',
      },
    );

    assert.deepEqual(
      parseBoardStageMessage(
        '[Board: sent back from Review to Build]\nReason: Two issues:\n- bug 1\n- bug 2',
      ),
      {
        stageName: 'Build',
        fromStageName: 'Review',
        sentBack: true,
        reason: 'Two issues:\n- bug 1\n- bug 2',
        prompt: '',
      },
    );
  });

  it('ignores non-board intents even when text starts with a board header', () => {
    const threadIntent: MessageIntent = {
      kind: 'thread',
      threadId: 't1',
      title: 'Chaos Tester',
    };

    const taskIntent: MessageIntent = {
      kind: 'task',
      fromId: 'b1',
      fromName: 'Reviewer Bot',
    };

    assert.equal(
      parseBoardStageMessage(
        '[Board: moved to Build]\n\nCheck why this fired',
        threadIntent,
      ),
      null,
    );

    assert.equal(
      parseBoardStageMessage(
        '[Board: sent back from Review to Build]\nReason: test',
        taskIntent,
      ),
      null,
    );
  });

  it('handles stage names containing brackets with and without intent', () => {
    const moveIntent: MessageIntent = {
      kind: 'board',
      stageId: 'review-qa',
      stageName: 'Review [QA]',
      fromStageName: 'Build [v2]',
    };

    assert.deepEqual(
      parseBoardStageMessage(
        '[Board: moved to Review [QA]]\n\nRun QA checks.',
        moveIntent,
      ),
      {
        stageName: 'Review [QA]',
        fromStageName: 'Build [v2]',
        sentBack: false,
        reason: undefined,
        prompt: 'Run QA checks.',
      },
    );

    const sendBackIntent: MessageIntent = {
      kind: 'board',
      stageId: 'build-v2',
      stageName: 'Build [v2]',
      fromStageName: 'Review [QA]',
      sentBack: true,
      reason: 'Missing edge case.',
    };

    assert.deepEqual(
      parseBoardStageMessage(
        '[Board: sent back from Review [QA] to Build [v2]]\nReason: Missing edge case.\n\nFix and re-run.',
        sendBackIntent,
      ),
      {
        stageName: 'Build [v2]',
        fromStageName: 'Review [QA]',
        sentBack: true,
        reason: 'Missing edge case.',
        prompt: 'Fix and re-run.',
      },
    );

    assert.deepEqual(
      parseBoardStageMessage('[Board: moved to Review [QA]]\n\nRun QA checks.'),
      {
        stageName: 'Review [QA]',
        sentBack: false,
        prompt: 'Run QA checks.',
      },
    );

    assert.deepEqual(
      parseBoardStageMessage(
        '[Board: sent back from Review [QA] to Build [v2]]\nReason: Missing edge case.\n\nFix and re-run.',
      ),
      {
        stageName: 'Build [v2]',
        fromStageName: 'Review [QA]',
        sentBack: true,
        reason: 'Missing edge case.',
        prompt: 'Fix and re-run.',
      },
    );
  });

  it('parses a new board task with structured userPrompt intent', () => {
    const userPrompt =
      'Lets do this - https://linear.app/team/issue/ENG-1/chat-scroll';

    const stagePrompt =
      'Before writing production code, gather baseline evidence.\n\nWhen you finish your work for Prepare, end your turn without calling loop_board move yet so the stage bots can review it. After they check in, address any relevant feedback (or skip what is not) and move to the next stage.';

    const intent: MessageIntent = {
      kind: 'board',
      stageId: 'prepare',
      stageName: 'Prepare',
      userPrompt,
    };

    assert.deepEqual(
      parseBoardStageMessage(`${userPrompt}\n\n${stagePrompt}`, intent),
      {
        stageName: 'Prepare',
        fromStageName: undefined,
        sentBack: false,
        userPrompt,
        prompt: stagePrompt,
      },
    );
  });

  it('parses a legacy new board task without intent using default stage prompts', () => {
    const userPrompt =
      'Lets do this - https://linear.app/team/issue/ENG-1/chat-scroll';

    const stagePrompt = [
      'Before writing production code, establish high-confidence baseline evidence for the builder.',
      '',
      '- Bug fixes: reproduce the issue up to 3 ways: automated tests, standalone scripts, and the actual running app (stronger with all 3). Capture baseline failure evidence (logs, stack traces, screenshots, or outputs).',
      '- New features: scour the codebase and connected knowledge bases to gather all relevant context, constraints, prior decisions, and edge cases needed to design the feature.',
      '',
      'In both cases, return with clear confidence and concrete evidence. Address any relevant challenges or gaps raised by stage bots before moving on. When ready, move this thread to Build with loop_board.',
      '',
      'When you finish your work for Prepare, end your turn without calling loop_board move yet so the stage bots can review it. After they check in, address any relevant feedback (or skip what is not) and move to the next stage.',
    ].join('\n');

    assert.deepEqual(
      parseBoardStageMessage(`${userPrompt}\n\n${stagePrompt}`),
      {
        stageName: 'Prepare',
        sentBack: false,
        userPrompt,
        prompt: stagePrompt,
      },
    );
  });

  it('parses a legacy new board task with only the stage bots review footer', () => {
    const userPrompt = 'Investigate memory spike';
    const footer =
      'When you finish your work for Triage, end your turn without calling loop_board move yet so the stage bots can review it. After they check in, address any relevant feedback (or skip what is not) and move to the next stage.';

    assert.deepEqual(parseBoardStageMessage(`${userPrompt}\n\n${footer}`), {
      stageName: 'Triage',
      sentBack: false,
      userPrompt,
      prompt: footer,
    });
  });

  it('returns null for normal user messages', () => {
    assert.equal(parseBoardStageMessage('Can we move this to Build?'), null);
  });

  it('strips [Board state] block and preserves structured boardState on stage moves and check-ins', () => {
    const boardState = {
      currentStageId: 'prepare',
      status: 'bots checked in',
      stages: [
        {id: 'prepare', name: 'Prepare', bots: ['Prepare Challenger']},
        {id: 'build', name: 'Build', bots: ['Build Reviewer']},
        {id: 'proof', name: 'Proof', bots: ['Proof Auditor']},
      ],
    };

    const intent: MessageIntent = {
      kind: 'board',
      stageId: 'prepare',
      stageName: 'Prepare',
      checkIn: true,
      boardState,
    };

    const text = [
      '[Board: all stage bots have checked in for Prepare]',
      '',
      '[Board state]',
      'Current: Prepare (bots checked in)',
      'Stages:',
      '- Prepare [current] (bots: Prepare Challenger)',
      '- Build (bots: Build Reviewer)',
      '- Proof (bots: Proof Auditor)',
      '[/Board state]',
      '',
      'No stage bots raised any gaps for Prepare. Call loop_board (action: "move") to advance to Build.',
    ].join('\n');

    assert.deepEqual(parseBoardStageMessage(text, intent), {
      stageName: 'Prepare',
      fromStageName: undefined,
      sentBack: false,
      checkIn: true,
      boardState,
      reason: undefined,
      prompt:
        'No stage bots raised any gaps for Prepare. Call loop_board (action: "move") to advance to Build.',
    });
  });

  it('parses [Board state] from text when intent is absent', () => {
    const text = [
      '[Board: moved to Build]',
      '',
      '[Board state]',
      'Current: Build (working)',
      'Stages:',
      '- Prepare (bots: Prepare Challenger)',
      '- Build [current] (bots: Build Reviewer)',
      '- Proof (bots: none)',
      '[/Board state]',
      '',
      'Implement the fix.',
    ].join('\n');

    assert.deepEqual(parseBoardStageMessage(text), {
      stageName: 'Build',
      sentBack: false,
      boardState: {
        currentStageId: 'build',
        status: 'working',
        stages: [
          {id: 'prepare', name: 'Prepare', bots: ['Prepare Challenger']},
          {id: 'build', name: 'Build', bots: ['Build Reviewer']},
          {id: 'proof', name: 'Proof', bots: []},
        ],
      },
      prompt: 'Implement the fix.',
    });
  });

  it('a first message that also says the card was sent back shows the task, the move and the reason', () => {
    const info = parseBoardStageMessage(
      [
        'Fix the export',
        '[Board: sent back from Build to Prepare]\nReason: Find the cause first.',
        'Reproduce it.',
      ].join('\n\n'),
      {
        kind: 'board',
        stageId: 'prepare',
        stageName: 'Prepare',
        fromStageName: 'Build',
        sentBack: true,
        reason: 'Find the cause first.',
        userPrompt: 'Fix the export',
      },
    );

    assert.equal(info?.userPrompt, 'Fix the export');
    assert.equal(info?.sentBack, true);
    assert.equal(info?.reason, 'Find the cause first.');
    assert.equal(info?.prompt, 'Reproduce it.');
  });

  it('a card the user handed back says so, with what they said', () => {
    const info = parseBoardStageMessage(
      '[Board: handed back in Build]\nReason: Add the tests.\nKeep what they did.',
      {
        kind: 'board',
        stageId: 'build',
        stageName: 'Build',
        reason: 'Add the tests.',
      },
    );

    assert.equal(info?.handedBack, true);
    assert.equal(info?.reason, 'Add the tests.');
    assert.equal(info?.prompt, 'Keep what they did.');
  });

  it('a step shows what the user said when they let the card go on to it', () => {
    const info = parseBoardStageMessage(
      '[Board: moved to Build]\n\n[Note from the user]\nNo new packages.\n[/Note]\n\nBuild it.',
      {
        kind: 'board',
        stageId: 'build',
        stageName: 'Build',
        fromStageName: 'Plan',
        note: 'No new packages.',
      },
    );

    assert.equal(info?.note, 'No new packages.');
    assert.equal(info?.sentBack, false);
    assert.match(info!.prompt, /Build it\.$/);
  });

  it('failed checks say so, with the output behind the toggle', () => {
    const info = parseBoardStageMessage(
      '[Board: checks failed in Build]\n\n1 of 2 failed.',
      {kind: 'board', stageId: 'build', stageName: 'Build'},
    );

    assert.equal(info?.checksFailed, true);
    assert.equal(info?.prompt, '1 of 2 failed.');
  });

  it('a card that was asked to go on says so, without the plumbing', () => {
    const info = parseBoardStageMessage(
      '[Board: still in Build]\n\nYour last turn ended before Build was finished.',
      {kind: 'board', stageId: 'build', stageName: 'Build'},
    );

    assert.equal(info?.goOn, true);
    assert.equal(
      info?.prompt,
      'Your last turn ended before Build was finished.',
    );
  });
});
