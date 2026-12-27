import {existsSync, mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

import {WERK_PRIVACY_URL, WERK_TERMS_URL} from '@n8n-werk/protocol/constants';

const ACCEPTED_MARKER = 'cli-terms-accepted';

/** True once the user has seen and accepted the interactive CLI first-run notice. */
export function hasAcceptedCliTerms(dataDir: string): boolean {
  return existsSync(join(dataDir, ACCEPTED_MARKER));
}

export interface FirstRunIo {
  stdin: NodeJS.ReadableStream & {isTTY?: boolean};
  stdout: NodeJS.WritableStream;
}

/**
 * Shows the Terms of Use, Privacy Policy, and telemetry notice on the first interactive CLI run,
 * and continues only after the user presses Enter. Returns false if the user aborted (Ctrl-C / EOF).
 */
export async function acceptTermsOnFirstRun(
  dataDir: string,
  io: FirstRunIo,
): Promise<boolean> {
  const marker = join(dataDir, ACCEPTED_MARKER);
  if (existsSync(marker)) return true;

  io.stdout.write(
    `By pressing Enter, you agree to the n8n Werk Terms of Use (${WERK_TERMS_URL}). Our Privacy Policy (${WERK_PRIVACY_URL}) explains how Werk uses data.\n`,
  );

  io.stdout.write(
    'Werk shares usage data and crash reports with n8n to improve the app. You can turn this off in Settings. (Run `werk settings set telemetryEnabled false`.)\n\n',
  );

  const accepted = await new Promise<boolean>(resolve => {
    let settled = false;

    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      rl.close();
      resolve(ok);
    };

    const rl = createInterface({
      input: io.stdin,
      output: io.stdout,
      terminal: io.stdin.isTTY === true,
    });

    rl.once('SIGINT', () => finish(false));
    rl.once('close', () => finish(false));
    rl.question('Press Enter to continue...', () => finish(true));
  });

  if (!accepted) return false;

  try {
    mkdirSync(dataDir, {recursive: true});
    writeFileSync(marker, '');
  } catch {
    // Shown again next time if the folder isn't writable.
  }

  return true;
}
