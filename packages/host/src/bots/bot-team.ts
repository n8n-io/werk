import type {StoredBot} from './bots';

/** Visit each manager and their direct reports in team order, even if stored links contain a cycle. */
export function* teamReports(root: StoredBot, bots: readonly StoredBot[]) {
  const children = new Map<string, StoredBot[]>();

  for (const bot of bots) {
    if (!bot.parentId || bot.id === root.id) continue;
    const group = children.get(bot.parentId);
    if (group) group.push(bot);
    else children.set(bot.parentId, [bot]);
  }

  const queue = [root];

  for (const manager of queue) {
    const reports = children.get(manager.id);
    if (!reports) continue;
    children.delete(manager.id);
    yield {manager, reports};
    queue.push(...reports);
  }
}
