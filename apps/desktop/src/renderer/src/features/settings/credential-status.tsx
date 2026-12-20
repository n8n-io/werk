import type {CredentialSummary} from '@n8n-werk/protocol/host-api/types';

import {StatusDot} from '@/components/status-dot';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';

import {credentialStatus} from './credential-state';

/** A ringed dot for a credential's state, with the details on hover. */
export function CredentialStatusDot({
  credential,
}: {
  credential: CredentialSummary;
}) {
  const {tone, label, pulse} = credentialStatus(credential);

  return (
    <Tooltip>
      <TooltipTrigger
        render={<span role="img" aria-label={label} />}
        className="flex"
      >
        <StatusDot tone={tone} pulse={pulse} />
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{label}</TooltipContent>
    </Tooltip>
  );
}
