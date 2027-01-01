import {z} from 'zod';

export const MAX_MESSAGE_REFERENCES = 16;
export const MAX_REFERENCE_ID_LENGTH = 120;
export const MAX_REFERENCE_LABEL_LENGTH = 120;
export const MAX_REFERENCE_KIND_LENGTH = 60;
export const MAX_REFERENCE_SUMMARY_LENGTH = 240;
export const MAX_REFERENCE_SOURCE_LENGTH = 120;
/** Max serialized UTF-8 byte size of one reference's `data` object. */
export const MAX_REFERENCE_DATA_BYTES = 16_384;
/** Max serialized UTF-8 byte size of all references on one message combined. */
export const MAX_MESSAGE_REFERENCES_BYTES = 65_536;
export const MAX_REFERENCE_DATA_DEPTH = 8;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const encoder = new TextEncoder();

export function measureUtf8Bytes(text: string): number {
  return encoder.encode(text).byteLength;
}

function validatePlainJsonValue(
  value: unknown,
  depth: number,
  seen: Set<object>,
): string | null {
  if (value === null) return null;
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return null;

  if (kind === 'number') {
    return Number.isFinite(value)
      ? null
      : 'reference data cannot contain NaN or Infinity.';
  }

  if (kind !== 'object') {
    return `reference data must be plain JSON (found ${kind}).`;
  }

  const obj = value as object;
  if (seen.has(obj))
    return 'reference data cannot contain circular references.';

  if (depth > MAX_REFERENCE_DATA_DEPTH) {
    return `reference data exceeds maximum nesting depth of ${MAX_REFERENCE_DATA_DEPTH}.`;
  }

  seen.add(obj);

  try {
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (item === undefined) {
          return 'reference data arrays cannot contain undefined.';
        }

        const err = validatePlainJsonValue(item, depth + 1, seen);
        if (err) return err;
      }

      return null;
    }

    const proto = Object.getPrototypeOf(obj);

    if (proto !== Object.prototype && proto !== null) {
      return 'reference data must be a plain JSON object.';
    }

    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      if (FORBIDDEN_KEYS.has(k)) {
        return `reference data contains forbidden key "${k}".`;
      }

      if (v === undefined) continue;
      const err = validatePlainJsonValue(v, depth + 1, seen);
      if (err) return err;
    }

    return null;
  } finally {
    seen.delete(obj);
  }
}

/** True when `value` is a plain JSON-serializable object within nesting depth limits. */
export function isPlainJsonObject(
  value: unknown,
): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;

  return validatePlainJsonValue(value, 0, new Set()) === null;
}

/**
 * Validates and deep-clones a plain JSON object for `MessageReference.data`, enforcing nesting depth and UTF-8 byte size.
 * Throws an `Error` with a descriptive message when invalid.
 */
export function sanitizePlainJsonObject(
  value: unknown,
  label = 'reference data',
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a plain object.`);
  }

  const proto = Object.getPrototypeOf(value);

  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${label} must be a plain JSON object.`);
  }

  const err = validatePlainJsonValue(value, 0, new Set());
  if (err) throw new Error(err);

  const json = JSON.stringify(value);

  if (measureUtf8Bytes(json) > MAX_REFERENCE_DATA_BYTES) {
    throw new Error(
      `${label} exceeds the ${MAX_REFERENCE_DATA_BYTES}-byte limit.`,
    );
  }

  return JSON.parse(json) as Record<string, unknown>;
}

/** Serialized UTF-8 byte size of a reference list. */
export function measureMessageReferenceBytes(
  references: readonly MessageReference[],
): number {
  return measureUtf8Bytes(JSON.stringify(references));
}

const ReferenceData = z
  .record(z.string(), z.unknown())
  .superRefine((value, ctx) => {
    const err = validatePlainJsonValue(value, 0, new Set());

    if (err) {
      ctx.addIssue({code: 'custom', message: err});

      return;
    }

    const json = JSON.stringify(value);

    if (measureUtf8Bytes(json) > MAX_REFERENCE_DATA_BYTES) {
      ctx.addIssue({
        code: 'custom',
        message: `Reference data exceeds the ${MAX_REFERENCE_DATA_BYTES}-byte limit.`,
      });
    }
  });

/**
 * Structured reference attached to a chat message (e.g. a 3D CAD part, file range, or external record).
 * Rendered in chat as a compact, accessible, inspectable chip; its payload is passed to the assistant as untrusted data.
 */
export const MessageReference = z.object({
  id: z.string().trim().min(1).max(MAX_REFERENCE_ID_LENGTH),
  label: z.string().trim().min(1).max(MAX_REFERENCE_LABEL_LENGTH),
  kind: z.string().trim().min(1).max(MAX_REFERENCE_KIND_LENGTH).optional(),
  summary: z
    .string()
    .trim()
    .min(1)
    .max(MAX_REFERENCE_SUMMARY_LENGTH)
    .optional(),
  source: z.string().trim().min(1).max(MAX_REFERENCE_SOURCE_LENGTH).optional(),
  data: ReferenceData.optional(),
});
export type MessageReference = z.infer<typeof MessageReference>;

export const MessageReferenceList = z
  .array(MessageReference)
  .max(MAX_MESSAGE_REFERENCES)
  .superRefine((list, ctx) => {
    if (measureMessageReferenceBytes(list) > MAX_MESSAGE_REFERENCES_BYTES) {
      ctx.addIssue({
        code: 'custom',
        message: `Message references exceed the ${MAX_MESSAGE_REFERENCES_BYTES}-byte total limit.`,
      });
    }
  });
export type MessageReferenceList = z.infer<typeof MessageReferenceList>;
