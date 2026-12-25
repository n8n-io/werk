import {createContext} from 'react';

/** How a rejected API key can be fixed from the transcript; absent where it can't, e.g. in a subagent's transcript. */
export interface KeyFix {
  /** The provider of the thread's model, e.g. "Anthropic". */
  provider: string;
  /** When the failing model uses a subscription credential, its label (e.g. "Claude subscription"). */
  subscriptionLabel?: string;
  /** The model's saved key is there but can't be unlocked with the system keychain (`CredentialSummary.keyLocked`). */
  keyLocked?: boolean;
  /** Reconnects a subscription credential in place; absent on web where local sign-in isn't available. */
  reconnectSubscription?: () => Promise<void>;
  /** Cancels an in-flight subscription reconnection. */
  cancelSubscriptionReconnect?: () => Promise<void>;
  /** Tests the key, then saves it for the thread's model. Never sends a chat message. */
  save: (apiKey: string) => Promise<void>;
  openSettings: () => void;
  /** Opens the settings where cloud sandbox keys live, for turns the sandbox failed rather than the model. */
  openCloudSettings: () => void;
}

export const KeyFixContext = createContext<KeyFix | undefined>(undefined);
