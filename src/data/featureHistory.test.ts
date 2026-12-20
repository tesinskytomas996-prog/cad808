import { describe, expect, it } from 'vitest';
import { createBlockWithHoleFilletedDocument } from './examples/blockWithHoleFilleted';
import {
  canMoveFeature,
  computeDirtyStartIndex,
  computeFeatureSignature,
  moveFeature,
  reorderFeatureToIndex,
  toggleFeatureEnabled,
} from './featureHistory';
import { getActiveOutputFeatureIds, resolveCadDocument } from './schema';

describe('data/featureHistory', () => {
  it('vypne a znovu zapne prvek historie bez smazání ze stromu', () => {
    const doc = createBlockWithHoleFilletedDocument();
    expect(getActiveOutputFeatureIds(doc)).toEqual(['top-edge-fillet']);

    const withoutFillet = toggleFeatureEnabled(doc, 'top-edge-fillet', false);
    expect(withoutFillet.features.find((f) => f.id === 'top-edge-fillet')?.enabled).toBe(false);
    expect(getActiveOutputFeatureIds(withoutFillet)).toEqual(['block-with-hole']);

    const restored = toggleFeatureEnabled(withoutFillet, 'top-edge-fillet', true);
    expect(getActiveOutputFeatureIds(restored)).toEqual(['top-edge-fillet']);
  });

  it('přeuspořádá nezávislé prvky a zamítne neplatné přesunutí před závislost', () => {
    const doc = createBlockWithHoleFilletedDocument();
    // 'hole-cylinder' a 'base-block' jsou na sobě nezávislé -> smí se prohodit
    expect(canMoveFeature(doc, 'hole-cylinder', 'up')).toBe(true);
    const reordered = moveFeature(doc, 'hole-cylinder', 'up');
    expect(reordered).not.toBeNull();
    expect(reordered?.features.map((f) => f.id)).toEqual([
      'hole-cylinder',
      'base-block',
      'block-with-hole',
      'top-edge-fillet',
    ]);

    // 'block-with-hole' závisí na obou -> nesmí jít výš
    expect(canMoveFeature(doc, 'block-with-hole', 'up')).toBe(false);
    expect(moveFeature(doc, 'block-with-hole', 'up')).toBeNull();

    // Přesun na index 0 pro fillet musí být odmítnut
    expect(reorderFeatureToIndex(doc, 'top-edge-fillet', 0)).toBeNull();
  });

  it('určí přesný počáteční index pro inkrementální přepočet cache', () => {
    const doc = createBlockWithHoleFilletedDocument();
    const sig1 = resolveCadDocument(doc, 1).features.map(computeFeatureSignature);

    const toggled = toggleFeatureEnabled(doc, 'top-edge-fillet', false);
    const sig2 = resolveCadDocument(toggled, 2).features.map(computeFeatureSignature);

    // První 3 prvky zůstaly beze změny -> přepočet začne až od indexu 3
    expect(computeDirtyStartIndex(sig1, sig2)).toBe(3);

    // Shodný dokument -> nic k přepočtu
    expect(computeDirtyStartIndex(sig1, sig1)).toBe(4);
  });
});
