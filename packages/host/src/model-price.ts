import {
  BIFROST_PROVIDER_ID,
  bifrostModelLookup,
  type Catalog,
  type ModelConfig,
} from '@n8n-werk/core';
import {CustomModelPrice, type ModelPrice} from '@n8n-werk/protocol';

/**
 * A model's rates now: what the user entered for a custom model, or what the models.dev catalog lists for the rest.
 * Null when there are none: a custom model without a price, or one the catalog doesn't list. A price in a hand-edited
 * settings file that doesn't parse counts as none, so it can't turn spend into NaN.
 */
export function modelPrice(
  catalog: Catalog,
  config: Pick<
    ModelConfig,
    'source' | 'providerId' | 'modelId' | 'price' | 'fast'
  >,
): ModelPrice | null {
  if (config.source === 'custom') {
    const parsed = CustomModelPrice.safeParse(config.price);

    return parsed.success ? parsed.data : null;
  }

  const catalogModel =
    catalog[config.providerId]?.models.find(m => m.id === config.modelId) ??
    (config.providerId === BIFROST_PROVIDER_ID
      ? bifrostModelLookup(catalog, config.modelId).model
      : undefined);

  if (config.fast && catalogModel?.fastMode?.cost) {
    return catalogModel.fastMode.cost;
  }

  return catalogModel?.cost ?? null;
}
