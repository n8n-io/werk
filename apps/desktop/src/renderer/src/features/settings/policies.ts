import {
  APPROVAL_POLICIES,
  ApprovalPolicy,
  NETWORK_ACCESS,
  NetworkAccess,
} from '@n8n-werk/protocol';
import {GitBranchIcon, GlobeIcon, WifiOffIcon} from 'lucide-react';
import {createElement, type ReactElement} from 'react';

import {AutonomyIcon} from '@/components/icons';

/** How far each policy fills the autonomy circle, from looking only to running everything unasked. */
const LEVELS: Record<ApprovalPolicy, 0 | 1 | 2 | 3> = {
  'read-only': 0,
  ask: 1,
  auto: 2,
  yolo: 3,
};

export const POLICIES: {
  value: ApprovalPolicy;
  label: string;
  detail: string;
  icon: (props: {size?: number}) => ReturnType<typeof AutonomyIcon>;
}[] = ApprovalPolicy.options.map(value => ({
  value,
  ...APPROVAL_POLICIES[value],
  icon: ({size}) => createElement(AutonomyIcon, {level: LEVELS[value], size}),
}));

const NETWORK_ICONS: Record<NetworkAccess, typeof GlobeIcon> = {
  off: WifiOffIcon,
  git: GitBranchIcon,
  full: GlobeIcon,
};

/** The network settings for commands, with an icon each. */
export const NETWORK_OPTIONS: {
  value: NetworkAccess;
  label: string;
  detail: string;
  icon: (props: {size?: number}) => ReactElement;
}[] = NetworkAccess.options.map(value => ({
  value,
  ...NETWORK_ACCESS[value],
  icon: ({size}) => createElement(NETWORK_ICONS[value], {size}),
}));
