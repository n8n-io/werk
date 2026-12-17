import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';
import {issueService, type IssueService} from '../issues/issue-service';

type IssueHandlers = Pick<
  Handlers,
  'getProjectIssues' | 'setThreadIssue' | 'listRecentIssues'
>;

/** The Linear issue calls, forwarded to the issue service, which keeps its Linear reads cached across calls. */
export function issueHandlers(
  ctx: AppContext,
  s: IssueService = issueService(ctx),
): IssueHandlers {
  return {
    getProjectIssues: s.getProjectIssues,
    setThreadIssue: s.setThreadIssue,
    listRecentIssues: s.listRecentIssues,
  };
}
