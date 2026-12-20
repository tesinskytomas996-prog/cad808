import { cadDocumentSchema, type CadDocument } from '../schema';
import rawBlockWithHoleFilleted from './blockWithHoleFilleted.json';

/**
 * Ukázkový model z Kroku 9: kvádr s válcovým otvorem a zaoblenými horními hranami.
 * Odkaz na hrany používá persistentní selektor `selector:outer-top`, takže přežije změnu parametrů.
 */
export function createBlockWithHoleFilletedDocument(): CadDocument {
  return cadDocumentSchema.parse(rawBlockWithHoleFilleted);
}
