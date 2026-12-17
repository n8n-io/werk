import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';
import {LinkPreviewService} from '../link-previews/link-preview-service';

export function linkPreviewHandlers(
  ctx: AppContext,
): Pick<Handlers, 'linkPreview'> {
  const service = ctx.mcpService;
  // Without the managed MCP service (MCP overridden or off) there are no connected apps to read from.
  if (!service) return {linkPreview: async () => ({state: 'unsupported'})};

  const previews = new LinkPreviewService(() => service);

  return {
    linkPreview: url => previews.get(url),
  };
}
