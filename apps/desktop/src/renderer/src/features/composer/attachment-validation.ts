import {MAX_ATTACHMENTS} from '@n8n-werk/protocol';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_MB,
  MAX_ATTACHMENT_NAME_LENGTH,
} from '@n8n-werk/protocol/host-api/inputs';

export interface AttachmentFileLike {
  readonly name: string;
  readonly size: number;
}

export type AttachmentRejectionReason = 'directory' | 'too-large' | 'too-many';

export interface RejectedAttachment {
  readonly name: string;
  readonly size: number;
  readonly reason: AttachmentRejectionReason;
}

export interface ValidateAttachmentsOptions<T extends AttachmentFileLike> {
  maxCount?: number;
  maxBytes?: number;
  isDirectory?: (file: T, index: number) => boolean;
}

export interface ValidateAttachmentsResult<T extends AttachmentFileLike> {
  readonly accepted: T[];
  readonly rejected: RejectedAttachment[];
  readonly notice: string | null;
}

const MAX_PRESERVED_EXT_LENGTH = 24;

/** Slices a string to at most `maxCodeUnits` UTF-16 code units without splitting a surrogate pair. */
function sliceCodeUnitsSafely(value: string, maxCodeUnits: number): string {
  if (maxCodeUnits <= 0) return '';
  if (value.length <= maxCodeUnits) return value;

  const sliced = value.slice(0, maxCodeUnits);
  const last = sliced.charCodeAt(sliced.length - 1);
  // Drop an unpaired leading high surrogate at the cut boundary.
  if (last >= 0xd800 && last <= 0xdbff) return sliced.slice(0, -1);

  return sliced;
}

/**
 * Strips control characters, trims whitespace, and truncates overly long file names while keeping the extension intact
 * so preview detection and media-type inference keep working across macOS, Linux, and Windows.
 */
export function normalizeAttachmentName(
  rawName: string,
  maxLength = MAX_ATTACHMENT_NAME_LENGTH,
): string {
  const cleaned = [...rawName]
    .filter(ch => {
      const code = ch.charCodeAt(0);

      return code >= 32 && code !== 0x7f;
    })
    .join('')
    .trim();

  if (!cleaned || cleaned.length <= maxLength) return cleaned;

  const dot = cleaned.lastIndexOf('.');
  const ext =
    dot > 0 && cleaned.length - dot <= MAX_PRESERVED_EXT_LENGTH
      ? cleaned.slice(dot)
      : '';

  if (ext && ext.length < maxLength) {
    const stem = sliceCodeUnitsSafely(
      cleaned.slice(0, dot),
      maxLength - ext.length,
    );

    return `${stem}${ext}`;
  }

  return sliceCodeUnitsSafely(cleaned, maxLength);
}

/** Formats a byte count into a short, readable size label (e.g. `24.5 MB`). */
export function formatFileSize(
  bytes: number,
  options?: {roundUp?: boolean},
): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;

  const gb = 1024 * 1024 * 1024;
  const mb = 1024 * 1024;
  const round = (n: number) =>
    (options?.roundUp ? Math.ceil(n * 10) / 10 : n)
      .toFixed(1)
      .replace(/\.0$/, '');

  if (bytes >= gb) {
    return `${round(bytes / gb)} GB`;
  }

  return `${round(bytes / mb)} MB`;
}

function displayName(rawName: string): string {
  const normalized = normalizeAttachmentName(rawName, 80);

  return normalized || 'file';
}

/** Single-file oversized message, rounded up so a file just over the limit never prints as "20 MB". */
export function formatOversizedFileError(
  rawName: string,
  bytes: number,
  maxBytes = MAX_ATTACHMENT_BYTES,
): string {
  const limitMb = Math.round(maxBytes / (1024 * 1024)) || MAX_ATTACHMENT_MB;

  return `${displayName(rawName)} is too large (${formatFileSize(bytes, {roundUp: true})}). Files must be under ${limitMb} MB.`;
}

/** Formats a concise, friendly explanation for any files skipped when attaching. */
export function formatAttachmentRejectionNotice(
  rejected: readonly RejectedAttachment[],
  options?: {
    maxBytes?: number;
    maxCount?: number;
    acceptedCount?: number;
  },
): string | null {
  if (rejected.length === 0) return null;

  const maxBytes = options?.maxBytes ?? MAX_ATTACHMENT_BYTES;
  const maxCount = options?.maxCount ?? MAX_ATTACHMENTS;
  const acceptedCount = options?.acceptedCount ?? 0;
  const limitMb = Math.round(maxBytes / (1024 * 1024)) || MAX_ATTACHMENT_MB;

  const tooLarge = rejected.filter(r => r.reason === 'too-large');
  const directories = rejected.filter(r => r.reason === 'directory');
  const tooMany = rejected.filter(r => r.reason === 'too-many');

  const reasonKinds =
    Number(tooLarge.length > 0) +
    Number(directories.length > 0) +
    Number(tooMany.length > 0);

  if (reasonKinds === 1) {
    if (directories.length > 0) {
      return "Folders can't be attached. Add them to the project instead.";
    }

    const [firstLarge, secondLarge] = tooLarge;

    if (firstLarge && tooLarge.length === 1) {
      return formatOversizedFileError(
        firstLarge.name,
        firstLarge.size,
        maxBytes,
      );
    }

    if (firstLarge && secondLarge && tooLarge.length === 2) {
      return `${firstLarge.name} and ${secondLarge.name} are too large. Files must be under ${limitMb} MB.`;
    }

    if (tooLarge.length > 2) {
      return `${tooLarge.length} files are too large. Files must be under ${limitMb} MB.`;
    }

    if (acceptedCount === 0) {
      return `You can attach up to ${maxCount} files per message.`;
    }

    const [firstTooMany] = tooMany;

    if (firstTooMany && tooMany.length === 1) {
      return `You can attach up to ${maxCount} files per message. ${firstTooMany.name} was skipped.`;
    }

    return `You can attach up to ${maxCount} files per message. ${tooMany.length} extra files were skipped.`;
  }

  const parts: string[] = [];

  if (directories.length > 0) {
    parts.push("folders can't be attached");
  }

  const [firstLarge] = tooLarge;

  if (firstLarge && tooLarge.length === 1) {
    parts.push(`${firstLarge.name} is over ${limitMb} MB`);
  } else if (tooLarge.length > 1) {
    parts.push(`${tooLarge.length} files are over ${limitMb} MB`);
  }

  if (tooMany.length > 0) {
    parts.push(`limit is ${maxCount} files per message`);
  }

  const noun = directories.length > 0 ? 'items' : 'files';

  return `Skipped ${rejected.length} ${noun}: ${parts.join('; ')}.`;
}

/**
 * Splits incoming files into those that can be attached right now and those that violate attachment constraints,
 * keeping valid files in multi-file drops and producing a single user-facing notice when anything was skipped.
 */
export function validateIncomingAttachments<T extends AttachmentFileLike>(
  files: readonly T[],
  existingCount: number,
  options?: ValidateAttachmentsOptions<T>,
): ValidateAttachmentsResult<T> {
  const maxCount = options?.maxCount ?? MAX_ATTACHMENTS;
  const maxBytes = options?.maxBytes ?? MAX_ATTACHMENT_BYTES;
  const isDirectory = options?.isDirectory;

  const accepted: T[] = [];
  const rejected: RejectedAttachment[] = [];

  for (const [i, file] of files.entries()) {
    if (isDirectory?.(file, i)) {
      rejected.push({
        name: displayName(file.name),
        size: file.size,
        reason: 'directory',
      });

      continue;
    }

    if (file.size > maxBytes) {
      rejected.push({
        name: displayName(file.name),
        size: file.size,
        reason: 'too-large',
      });

      continue;
    }

    if (existingCount + accepted.length >= maxCount) {
      rejected.push({
        name: displayName(file.name),
        size: file.size,
        reason: 'too-many',
      });

      continue;
    }

    accepted.push(file);
  }

  const notice = formatAttachmentRejectionNotice(rejected, {
    maxBytes,
    maxCount,
    acceptedCount: accepted.length,
  });

  return {accepted, rejected, notice};
}

/** True when a browser file read failed because the file was moved, deleted, a folder, or lacked permissions. */
export function isUnreadableFileError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as {name: unknown}).name) : '';

  return (
    name === 'NotReadableError' ||
    name === 'NotFoundError' ||
    name === 'SecurityError'
  );
}
