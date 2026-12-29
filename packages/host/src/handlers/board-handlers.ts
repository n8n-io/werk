import type {AppContext} from '../app-context';
import {boardService} from '../board/board-service';
import type {Handlers} from '../dispatcher';

type BoardHandlers = Pick<
  Handlers,
  | 'sendToBoard'
  | 'moveBoardCard'
  | 'approveBoardCard'
  | 'removeFromBoard'
  | 'updateBoardConfig'
  | 'enableBoard'
  | 'deleteBoard'
  | 'configureFlow'
  | 'decideFlow'
  | 'moveFlowItem'
  | 'pauseFlowItem'
  | 'takeOverFlowItem'
  | 'handBackFlowItem'
  | 'retryFlowItem'
  | 'getFlowItem'
  | 'getFlowComparisons'
  | 'skipFlowReview'
>;

export function boardHandlers(ctx: AppContext): BoardHandlers {
  const s = boardService(ctx);

  return {
    sendToBoard: async input => {
      const res = await s.sendToBoard(input);
      ctx.telemetry.track('board_thread_moved', {
        to_stage: input.stageId ?? 'default',
        source: 'user',
      });

      return res;
    },
    moveBoardCard: async input => {
      const res = await s.moveBoardCard(input);
      ctx.telemetry.track('board_thread_moved', {
        to_stage: input.toStageId,
        source: 'user',
      });

      return res;
    },
    approveBoardCard: input => s.approveBoardCard(input),
    removeFromBoard: input => s.removeFromBoard(input),
    updateBoardConfig: input => s.updateBoardConfig(input),
    enableBoard: input => s.enableBoard(input),
    deleteBoard: async input => {
      const res = s.deleteBoard(input);
      await ctx.flows.cancelWorkspace(input.workspaceId);

      return res;
    },
    configureFlow: input => ctx.flows.configure(input),
    decideFlow: async input => {
      const res = await ctx.flows.decide(input);
      ctx.telemetry.track('board_thread_moved', {
        to_stage: res.stageId,
        source: 'user',
      });

      return res;
    },
    moveFlowItem: async input => {
      const res = await ctx.flows.move(input);
      ctx.telemetry.track('board_thread_moved', {
        to_stage: res.stageId,
        source: 'user',
      });

      return res;
    },
    pauseFlowItem: input => ctx.flows.pause(input),
    takeOverFlowItem: input => ctx.flows.takeOver(input),
    handBackFlowItem: async input => {
      const res = await ctx.flows.handBack(input);
      ctx.telemetry.track('board_thread_moved', {
        to_stage: res.stageId,
        source: 'user',
      });

      return res;
    },
    retryFlowItem: input => ctx.flows.retry(input),
    getFlowItem: itemId => ctx.flows.view(itemId),
    getFlowComparisons: workspaceId => ctx.flows.comparisons(workspaceId),
    skipFlowReview: input => ctx.flows.skipReview(input),
  };
}
