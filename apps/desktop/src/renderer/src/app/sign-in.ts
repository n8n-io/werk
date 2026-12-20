const VERIFIER_KEY = 'n8n-werk.signInVerifier';
const LEGACY_VERIFIER_KEY = 'n8n-loop.signInVerifier';

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

const OPERATING_SYSTEMS: [RegExp, string][] = [
  [/iPhone|iPad/, 'iOS'],
  [/Android/, 'Android'],
  [/Mac/, 'Mac'],
  [/Windows/, 'Windows'],
];

function deviceName(): string {
  const ua = navigator.userAgent;
  const os = OPERATING_SYSTEMS.find(([test]) => test.test(ua))?.[1] ?? 'Linux';

  return `Browser on ${os}`;
}

/** Sends the browser to sign in, keeping the PKCE verifier for when it comes back. */
export async function startSignIn(base: string): Promise<void> {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
    ),
  );

  sessionStorage.setItem(VERIFIER_KEY, verifier);
  location.assign(
    `${base}/auth/start?${new URLSearchParams({
      redirect: location.pathname,
      challenge,
      device: deviceName(),
    })}`,
  );
}

/**
 * When the page loads with `?code=` from a sign-in, trades it for this browser's session token and tidies the address.
 * Undefined when there's no code to trade.
 */
export async function finishSignIn(base: string): Promise<string | undefined> {
  const url = new URL(location.href);
  const code = url.searchParams.get('code');
  if (!code) return undefined;
  url.searchParams.delete('code');
  history.replaceState(null, '', url.pathname + url.search + url.hash);

  const verifier =
    sessionStorage.getItem(VERIFIER_KEY) ??
    sessionStorage.getItem(LEGACY_VERIFIER_KEY);

  sessionStorage.removeItem(VERIFIER_KEY);
  sessionStorage.removeItem(LEGACY_VERIFIER_KEY);
  if (!verifier) throw new Error('This sign-in started elsewhere. Try again.');

  const res = await fetch(`${base}/auth/token`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({code, verifier}),
  });

  const body = (await res.json()) as {token?: string; error?: string};
  if (!res.ok || !body.token)
    throw new Error(body.error ?? 'Sign-in failed. Try again.');

  return body.token;
}
