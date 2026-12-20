import type { FormatCapabilities } from './types';

/**
 * Adaptér formátu IGES 5.3.
 * Export je delegován do OpenCascade.js (IGESControl_Writer).
 * Import IGES není v aktuální verzi implementován (výslovně označeno).
 */
export function validateIgesOutput(content: string): boolean {
  return content.length > 0 && content.includes('S      1');
}

export const igesFormatCapabilities: FormatCapabilities = {
  formatId: 'iges',
  label: 'IGES 5.3',
  fileExtension: '.iges',
  mimeType: 'model/iges',
  supportsExport: true,
  supportsImport: false,
  note: 'Export přes OpenCascade.js (IGESControl_Writer). Import zatím není implementován.',
};
