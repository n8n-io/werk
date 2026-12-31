import {PlugIcon} from 'lucide-react';
import {useContext, useState} from 'react';

import {cn} from '@/lib/utils';

import {McpBrandsContext} from './use-mcp-brands';

/** A server's logo at text size, or a plug when it has none. */
export function McpLogo({
  server,
  size = 14,
  className,
}: {
  server: string;
  size?: number;
  className?: string;
}) {
  const icon = useContext(McpBrandsContext)[server]?.icon;
  const [broken, setBroken] = useState(false);
  if (!icon || broken)
    return (
      <PlugIcon
        size={size - 2}
        className={cn('shrink-0 opacity-70', className)}
      />
    );

  return (
    <img
      src={icon}
      alt=""
      width={size}
      height={size}
      onError={() => setBroken(true)}
      className={cn(
        'shrink-0 rounded-[4px] bg-white/90 object-cover ring-1 ring-black/5',
        className,
      )}
    />
  );
}
