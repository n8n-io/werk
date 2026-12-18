import type {
  Attachment,
  ClientMsg,
  CoreEvent,
  ExternalOrigin,
} from '@n8n-loop/protocol';
import type {ModManifest} from '@n8n-loop/protocol/host-api/mods';

/** Minimal bot metadata exposed to host mods. */
export interface ModBotInfo {
  id: string;
  name: string;
  job: string;
  threadId: string;
  projectId: string;
}

/** Bot lifecycle and delegation events emitted to host mods. */
export type BotModEvent =
  | {type: 'created'; bot: ModBotInfo}
  | {type: 'updated'; bot: ModBotInfo; previousName?: string}
  | {type: 'removed'; botId: string}
  | {type: 'bot-delegated'; fromBotId: string; toBotId: string}
  | {type: 'thread-delegated'; botId: string; threadId: string};

/** Prompt addition returned by a mod's `extendBotPrompt` hook. */
export interface BotPromptAddition {
  text: string;
  /** When true, tells Loop this bot can reach the user outside the desktop app (e.g. via Telegram). */
  externalChannel?: boolean;
}

export interface ModDeliverMessage {
  text: string;
  attachments?: Attachment[];
  external?: ExternalOrigin;
}

export interface ModSaveAttachmentInput {
  name: string;
  mediaType: string;
  data: Uint8Array;
}

export interface ModThreadOwner {
  bot: ModBotInfo;
  threadTitle?: string;
}

export interface ModWorkspaceDir {
  name: string;
  path: string;
}

/**
 * Runtime context passed to a host mod's `onStart(ctx)`.
 * Gives channel and automation mods clean, scoped access to Loop without touching core/host internals.
 */
export interface HostModContext {
  readonly modId: string;
  readonly manifest: ModManifest;
  readonly folderPath: string;
  readonly storage: {
    get<T = unknown>(key: string): T | undefined;
    set(key: string, value: unknown): void;
    delete(key: string): void;
    all(): Record<string, unknown>;
  };
  readonly secrets: {
    get(key: string): string | undefined;
    has(key: string): boolean;
  };
  readonly rpc: {
    handle(
      method: string,
      fn: (payload: unknown) => unknown | Promise<unknown>,
    ): () => void;
  };
  onThreadEvent(
    fn: (threadId: string, event: CoreEvent) => void | Promise<void>,
  ): () => void;
  onTurnFinished(fn: (threadId: string) => void | Promise<void>): () => void;
  onBotEvent(fn: (event: BotModEvent) => void | Promise<void>): () => void;
  extendBotPrompt(
    fn: (bot: ModBotInfo) => string | BotPromptAddition | void,
  ): () => void;
  readonly bots: {
    all(): ModBotInfo[];
    get(id: string): ModBotInfo | undefined;
    ofThread(threadId: string): ModBotInfo | undefined;
    deliver(threadId: string, message: ModDeliverMessage): string | null;
  };
  readonly threads: {
    events(threadId: string): readonly CoreEvent[];
    running(threadId: string): boolean;
    owner(threadId: string): ModThreadOwner | undefined;
    respondApproval(
      threadId: string,
      msg: Extract<ClientMsg, {type: 'approval.respond'}>,
    ): Promise<void>;
    saveAttachment(
      threadId: string,
      input: ModSaveAttachmentInput,
    ): Promise<Attachment>;
    workspaceDirs(threadId: string): ModWorkspaceDir[];
  };
  readonly log: {
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
  };
}

/** Shape exported as default (or returned by `defineHostMod`) from a mod's host entrypoint. */
export interface HostModDefinition {
  onStart?(ctx: HostModContext): void | Promise<void>;
  onStop?(): void | Promise<void>;
}

/** Identity helper for authoring typed host mods. */
export function defineHostMod(def: HostModDefinition): HostModDefinition {
  return def;
}
