import type {LocalApi} from '@n8n-werk/protocol/host-api/ipc';
import {useEffect} from 'react';

import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {dismissNotice, showNotice} from '@/lib/notify';

import {shouldShowClaudeCliNotice} from './claude-cli-notice-logic';

export const CLAUDE_CLI_NOTICE_ID = 'claude-cli-update';
const DISMISSED_STORAGE_KEY = 'n8n-werk:claude-cli-dismissed-version';

/** The version offered in this session so switching threads does not re-trigger the notice. */
let offeredVersion: string | undefined;

function readDismissedVersion(): string | null {
  try {
    return localStorage.getItem(DISMISSED_STORAGE_KEY);
  } catch {
    return null;
  }
}

function rememberDismissedVersion(version: string): void {
  try {
    localStorage.setItem(DISMISSED_STORAGE_KEY, version);
  } catch {
    // Ignore storage errors (e.g. private mode / quota).
  }
}

/**
 * Quietly notifies the user once per Claude CLI release when they are using a Claude subscription model
 * and a newer Claude CLI is available. Dismissing remembers that version so it does not nag.
 */
export function useClaudeCliNotice(
  local: LocalApi | undefined,
  claudeSubscriptionCredentialId: string | null,
): void {
  useEffect(() => {
    if (!local || !claudeSubscriptionCredentialId) return;

    let cancelled = false;

    const runUpdate = async (credentialId: string, targetVersion: string) => {
      showNotice({
        id: CLAUDE_CLI_NOTICE_ID,
        sticky: true,
        tone: 'busy',
        title: 'Updating Claude CLI…',
        lines: ['This may take a moment.'],
      });

      try {
        const next = await host.updateClaudeCli(credentialId);
        const version = next.installedVersion ?? targetVersion;
        offeredVersion = next.latestVersion ?? version;

        showNotice({
          id: CLAUDE_CLI_NOTICE_ID,
          tone: 'done',
          title: `Claude CLI updated to v${version}`,
          lines: ['Available Claude models have been refreshed.'],
        });
      } catch (err: unknown) {
        showNotice({
          id: CLAUDE_CLI_NOTICE_ID,
          sticky: true,
          tone: 'error',
          title: 'Could not update Claude CLI',
          lines: [ipcErrorMessage(err)],
          actions: [
            {
              label: 'Dismiss',
              quiet: true,
              onClick: () => {
                rememberDismissedVersion(targetVersion);
                dismissNotice(CLAUDE_CLI_NOTICE_ID);
              },
            },
          ],
          onDismiss: () => {
            rememberDismissedVersion(targetVersion);
          },
        });
      }
    };

    void host
      .claudeCliVersion()
      .then(status => {
        if (cancelled || !status) return;

        const latest = status.latestVersion;
        const dismissedVersion = readDismissedVersion();

        if (
          !latest ||
          !shouldShowClaudeCliNotice({
            updateAvailable: status.updateAvailable,
            latestVersion: latest,
            dismissedVersion,
            offeredVersion,
          })
        ) {
          return;
        }

        offeredVersion = latest;

        let startedUpdate = false;

        showNotice({
          id: CLAUDE_CLI_NOTICE_ID,
          sticky: true,
          tone: 'info',
          title: 'Claude CLI update available',
          lines: [
            status.installedVersion
              ? `v${status.installedVersion} → v${latest} for the latest Claude models.`
              : `Update to v${latest} for the latest Claude models.`,
          ],
          actions: [
            {
              label: 'Update',
              primary: true,
              onClick: () => {
                startedUpdate = true;
                void runUpdate(claudeSubscriptionCredentialId, latest);
              },
            },
            {
              label: 'Dismiss',
              quiet: true,
              onClick: () => {
                rememberDismissedVersion(latest);
                dismissNotice(CLAUDE_CLI_NOTICE_ID);
              },
            },
          ],
          onDismiss: () => {
            if (!startedUpdate) {
              rememberDismissedVersion(latest);
            }
          },
        });
      })
      .catch(() => {
        // Non-fatal: version check fails quietly when offline.
      });

    return () => {
      cancelled = true;
    };
  }, [local, claudeSubscriptionCredentialId]);
}
