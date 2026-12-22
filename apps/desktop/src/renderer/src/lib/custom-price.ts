import type {ModelSummary} from '@n8n-werk/protocol/host-api/types';

export type CustomModelPrice = NonNullable<ModelSummary['price']>;

export const PRICE_FIELDS = [
  {key: 'input', label: 'Input'},
  {key: 'output', label: 'Output'},
  {key: 'cacheRead', label: 'Cache read'},
  {key: 'cacheWrite', label: 'Cache write'},
] as const;

type PriceKey = (typeof PRICE_FIELDS)[number]['key'];
export type PriceText = Record<PriceKey, string>;

/** A saved price as the form's boxes show it: blank where none was given. */
export const priceText = (
  p: CustomModelPrice | null | undefined,
): PriceText => ({
  input: p?.input?.toString() ?? '',
  output: p?.output?.toString() ?? '',
  cacheRead: p?.cacheRead?.toString() ?? '',
  cacheWrite: p?.cacheWrite?.toString() ?? '',
});

/**
 * The price typed into the form: none when every box is blank, or the rates when input and output are both filled and
 * every filled box is a number from 0 to 10,000. `invalid` says what's wrong otherwise.
 */
export function parsePrice(
  text: PriceText,
): {price: CustomModelPrice | undefined} | {invalid: string} {
  const values: Partial<Record<PriceKey, number>> = {};

  for (const {key} of PRICE_FIELDS) {
    const raw = text[key].trim();
    if (!raw) continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 10_000)
      return {invalid: 'Prices are dollars per million tokens, 0 or more.'};
    values[key] = n;
  }

  if (Object.keys(values).length === 0) return {price: undefined};
  if (values.input === undefined || values.output === undefined)
    return {invalid: 'Enter both the input and output price.'};

  return {
    price: {
      input: values.input,
      output: values.output,
      ...(values.cacheRead !== undefined && {cacheRead: values.cacheRead}),
      ...(values.cacheWrite !== undefined && {cacheWrite: values.cacheWrite}),
    },
  };
}
