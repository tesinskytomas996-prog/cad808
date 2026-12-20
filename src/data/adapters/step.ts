import type { FormatCapabilities } from './types';

/**
 * Adaptér formátu STEP (ISO 10303-21).
 * Vlastní B-Rep serializace a parsování probíhá v OpenCascade.js (src/kernel/backends/opencascade/ioBridge.ts);
 * tento modul drží čistou validaci hlavičky a metadata bez závislosti na OpenCascade.js.
 */
export function validateStepHeader(content: string): { readonly ok: boolean; readonly message?: string } {
  const trimmed = content.trim();
  if (!trimmed.startsWith('ISO-10303-21')) {
    return {
      ok: false,
      message: 'Neplatný STEP soubor: chybí hlavička "ISO-10303-21".',
    };
  }
  if (!trimmed.includes('END-ISO-10303-21')) {
    return {
      ok: false,
      message: 'Neplatný STEP soubor: chybí ukončovací značka "END-ISO-10303-21".',
    };
  }
  return { ok: true };
}

export const stepFormatCapabilities: FormatCapabilities = {
  formatId: 'step',
  label: 'STEP (ISO 10303-21)',
  fileExtension: '.step',
  mimeType: 'application/step',
  supportsExport: true,
  supportsImport: true,
  note: 'Plný B-Rep import i export delegovaný do OpenCascade.js workeru (STEPControl_Writer/Reader).',
};
