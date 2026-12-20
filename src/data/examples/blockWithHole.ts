import { loadModelFromJson } from '../loader';
import type { CadDocument } from '../types';
import rawBlockWithHole from './blockWithHole.json';

/**
 * Vrátí validovaný ukázkový model: kvádr s válcovým otvorem řízený parametry
 * width (šířka), height (výška), depth (hloubka) a holeDiameter (průměr díry).
 * Používá booleovskou operaci cut, která bude provedena až v B-Rep kernelu (OpenCascade.js).
 */
export function createBlockWithHoleDocument(): CadDocument {
  const result = loadModelFromJson(JSON.stringify(rawBlockWithHole));
  if (!result.ok) {
    const summary = result.errors.map((err) => `${err.path}: ${err.message}`).join('; ');
    throw new Error(`Ukázkový model blockWithHole.json neprošel validací: ${summary}`);
  }
  return result.data;
}
