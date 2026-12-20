import type { CadDocument, CadFeature, ResolvedCadFeature } from './types';

/**
 * Čisté pomocné funkce pro manipulaci se stromem historie prvků (Krok 8).
 * Podporují zapnutí/vypnutí, změnu pořadí a výpočet inkrementální hranice cache.
 */

export function isFeatureEnabled(feature: { readonly enabled?: boolean }): boolean {
  return feature.enabled !== false;
}

export function getFeatureDependencies(feature: CadFeature | ResolvedCadFeature): readonly string[] {
  switch (feature.kind) {
    case 'boolean':
      return [feature.targetId, feature.toolId];
    case 'fillet':
    case 'chamfer':
    case 'shell':
      return [feature.targetId];
    default:
      return [];
  }
}

export function toggleFeatureEnabled(doc: CadDocument, featureId: string, enabled?: boolean): CadDocument {
  const features = doc.features.map((feature) => {
    if (feature.id !== featureId) {
      return feature;
    }
    const nextEnabled = enabled ?? !isFeatureEnabled(feature);
    return { ...feature, enabled: nextEnabled };
  });
  return { ...doc, features };
}

export function canMoveFeature(
  doc: CadDocument,
  featureId: string,
  direction: 'up' | 'down',
): boolean {
  const index = doc.features.findIndex((f) => f.id === featureId);
  if (index === -1) return false;
  const targetIndex = direction === 'up' ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= doc.features.length) return false;

  const candidate = [...doc.features];
  const [moved] = candidate.splice(index, 1);
  if (!moved) return false;
  candidate.splice(targetIndex, 0, moved);
  return isFeatureOrderValid(candidate);
}

/**
 * Ověří, že každá závislost (targetId / toolId) leží ve stromu historie před prvkem, který ji využívá.
 */
export function isFeatureOrderValid(features: readonly CadFeature[]): boolean {
  const seen = new Set<string>();
  for (const feature of features) {
    const deps = getFeatureDependencies(feature);
    for (const depId of deps) {
      if (!seen.has(depId)) {
        return false;
      }
    }
    seen.add(feature.id);
  }
  return true;
}

export function moveFeature(
  doc: CadDocument,
  featureId: string,
  direction: 'up' | 'down',
): CadDocument | null {
  const index = doc.features.findIndex((f) => f.id === featureId);
  if (index === -1) return null;
  const targetIndex = direction === 'up' ? index - 1 : index + 1;
  if (targetIndex < 0 || targetIndex >= doc.features.length) return null;
  return reorderFeatureToIndex(doc, featureId, targetIndex);
}

export function reorderFeatureToIndex(
  doc: CadDocument,
  featureId: string,
  targetIndex: number,
): CadDocument | null {
  const currentIndex = doc.features.findIndex((f) => f.id === featureId);
  if (currentIndex === -1) return null;
  const clamped = Math.max(0, Math.min(doc.features.length - 1, targetIndex));
  if (clamped === currentIndex) return doc;

  const nextFeatures = [...doc.features];
  const [moved] = nextFeatures.splice(currentIndex, 1);
  if (!moved) return null;
  nextFeatures.splice(clamped, 0, moved);

  if (!isFeatureOrderValid(nextFeatures)) {
    return null;
  }

  return { ...doc, features: nextFeatures };
}

/**
 * Deterministický podpis vyhodnoceného prvku pro inkrementální cache v kernelu.
 */
export function computeFeatureSignature(feature: ResolvedCadFeature): string {
  return JSON.stringify(feature);
}

/**
 * Vrátí index prvního prvku, od kterého je potřeba model přepočítat.
 * Prvky před tímto indexem mají shodné pořadí i podpisy jako v předchozí revizi.
 */
export function computeDirtyStartIndex(
  previousSignatures: readonly string[],
  nextSignatures: readonly string[],
): number {
  const limit = Math.min(previousSignatures.length, nextSignatures.length);
  for (let i = 0; i < limit; i += 1) {
    if (previousSignatures[i] !== nextSignatures[i]) {
      return i;
    }
  }
  return limit;
}
