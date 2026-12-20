import {isRemote} from '@n8n-werk/host/node';

/**
 * On a machine the user isn't sitting at, how to finish an MCP sign-in: the sign-in page returns to a callback on this
 * machine's 127.0.0.1, which their browser can only reach through a forwarded port. Undefined on their own machine.
 */
export function remoteSignInHint(
  authorizationUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (!isRemote(env)) return undefined;
  let redirect: URL;

  try {
    redirect = new URL(
      new URL(authorizationUrl).searchParams.get('redirect_uri') ?? '',
    );
  } catch {
    return undefined;
  }

  if (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(redirect.hostname))
    return undefined;
  const port = redirect.port || '80';
  const [, , host] = (env.SSH_CONNECTION ?? '').split(' ');

  return `This runs on another machine: the page returns to ${redirect.origin}, which your browser reaches through a forwarded port. Before you open it, run on your computer:\n  ssh -N -L ${port}:127.0.0.1:${port} ${host ? `<you>@${host}` : '<this machine>'}\n`;
}
