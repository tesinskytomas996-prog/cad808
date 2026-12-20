import { loadModelFromJson, serializeModelToJson, type LoadResult } from './loader';
import type { CadDocument } from './schema';

export * from './adapters/index';

/**
 * Rozhraní pro adaptéry vstupních/výstupních formátů CAD dokumentu.
 */
export interface IModelFormatAdapter {
  readonly formatId: string;
  readonly label: string;
  readonly fileExtension: string;
  parse(content: string): LoadResult<CadDocument>;
  serialize(doc: CadDocument): string;
}

export const jsonV1Adapter: IModelFormatAdapter = {
  formatId: 'cad-json-v2',
  label: 'CAD JSON (v2)',
  fileExtension: '.cad.json',
  parse: loadModelFromJson,
  serialize: serializeModelToJson,
};
