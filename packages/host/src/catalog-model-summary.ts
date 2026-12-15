import type {CatalogModel} from '@n8n-loop/core';
import type {CatalogModelSummary} from '@n8n-loop/protocol/host-api/types';

/** Use the same model details for provider lists and gateway imports. */
export function catalogModelSummary(model: CatalogModel): CatalogModelSummary {
  const {
    id,
    name,
    contextWindow,
    reasoning,
    cost,
    releaseDate,
    input,
    preview,
    lab,
  } = model;

  return {
    id,
    name,
    contextWindow,
    reasoning,
    cost,
    releaseDate,
    input,
    ...(preview && {preview}),
    lab,
  };
}
