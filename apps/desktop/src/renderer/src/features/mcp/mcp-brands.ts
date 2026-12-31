import type {McpServerStatus} from '@n8n-werk/protocol';

export type McpBrand = Pick<McpServerStatus, 'icon' | 'catalogName'>;

export function brandsByServer(
  servers: Pick<McpServerStatus, 'name' | 'icon' | 'catalogName'>[],
): Record<string, McpBrand> {
  return Object.fromEntries(
    servers.map(({name, icon, catalogName}) => [name, {icon, catalogName}]),
  );
}
