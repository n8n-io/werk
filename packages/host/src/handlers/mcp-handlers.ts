import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';

export function mcpHandlers(
  ctx: Pick<AppContext, 'mcp' | 'threads' | 'telemetry'>,
): Pick<Handlers, 'mcp' | 'mcpCatalog'> {
  return {
    async mcpCatalog(query) {
      return ctx.mcp.catalog(query);
    },
    async mcp(req) {
      // Every session is rebuilt, so they pick up the changed tools with their next message. MCP servers are shared by every project.
      const invalidate = () => ctx.threads.invalidateAll();

      if (req.type === 'mcp.signIn') {
        // The user finishes in the browser; the view shows progress meanwhile.
        ctx.mcp.signIn(req.name).then(
          () => {
            invalidate();
            ctx.telemetry.track('mcp_server_connected', {
              server_id: req.name,
              auth_type: 'oauth',
              source: 'user',
            });
          },
          () => {},
        );
      } else if (req.type === 'mcp.cancelSignIn') {
        // A cancel changes no tools, so sessions keep what they have.
        await ctx.mcp.handle(req);
      } else {
        await ctx.mcp.handle(req);

        if (req.type === 'mcp.save') {
          ctx.telemetry.track('mcp_server_connected', {
            server_id: req.name,
            auth_type: 'url' in req.config ? 'http' : 'stdio',
            source: 'user',
          });
        } else if (req.type === 'mcp.remove') {
          ctx.telemetry.track('mcp_server_removed', {
            server_id: req.name,
            source: 'user',
          });
        }

        if (req.type !== 'mcp.list') invalidate();
      }

      return ctx.mcp.view();
    },
  };
}
