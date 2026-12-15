import type {FusionRequest} from '@n8n-loop/protocol';
import type {AppSettings} from '@n8n-loop/protocol/host-api/types';

export type FusionModel = Pick<
  AppSettings['models'][number],
  'id' | 'name' | 'providerName' | 'keySource'
>;

/** Prefer the primary's provider and, for free routes, other free models. */
export function fusionModels(
  models: FusionModel[],
  primary: string | null,
): FusionModel[] {
  const available = new Map<string, FusionModel>();

  for (const model of models) {
    if (model.keySource !== 'missing') available.set(model.id, model);
  }

  const first = primary && available.get(primary);
  if (first) available.delete(first.id);

  if (!first) return [...available.values()];

  const rank = (model: FusionModel) =>
    Number(model.providerName !== first.providerName) +
    (first.id.endsWith(':free') && !model.id.endsWith(':free') ? 2 : 0);

  return [first, ...[...available.values()].sort((a, b) => rank(a) - rank(b))];
}

export function fusionPreset(
  mode: FusionRequest['mode'],
  models: FusionModel[],
): FusionRequest {
  return {
    mode,
    modelIds: models.slice(0, mode === 'balanced' ? 3 : 2).map(m => m.id),
  };
}

/** Never silently substitute another participant if settings change after selection. */
export function fusionReady(
  {mode, modelIds}: FusionRequest,
  models: FusionModel[],
): boolean {
  return (
    modelIds.length >= (mode === 'balanced' ? 3 : 2) &&
    modelIds.length <= (mode === 'fast' ? 2 : 3) &&
    new Set(modelIds).size === modelIds.length &&
    modelIds.every(id => models.some(m => m.id === id))
  );
}
