/**
 * Čistá pomocná logika pro složkový zdroj profilů (DXF/STEP/IGES) — KROK 11.
 * Neimportuje `node:fs`, aby zůstala kompatibilní i s browserovým bundle;
 * čtení ze souborového systému řeší CLI skript `scripts/importProfiles.ts`.
 */

export type NativeCadExtension = 'dxf' | 'step' | 'stp' | 'iges' | 'igs' | 'csv';

export interface FolderMatchRule {
  /** Regulární výraz s první zachytávací skupinou pro kód profilu (výchozí: název bez přípony). */
  readonly fileNamePattern: string;
}

export const DEFAULT_FOLDER_MATCH_RULE: FolderMatchRule = {
  fileNamePattern: '^([A-Za-z0-9_-]+)',
};

export function detectCadFileExtension(fileName: string): NativeCadExtension | null {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.dxf')) return 'dxf';
  if (lower.endsWith('.step')) return 'step';
  if (lower.endsWith('.stp')) return 'stp';
  if (lower.endsWith('.iges')) return 'iges';
  if (lower.endsWith('.igs')) return 'igs';
  if (lower.endsWith('.csv')) return 'csv';
  return null;
}

export function extractProfileCodeFromFileName(
  fileName: string,
  rule: FolderMatchRule = DEFAULT_FOLDER_MATCH_RULE,
): string | null {
  const baseName = fileName.split(/[\\/]/).pop() ?? fileName;
  const withoutExt = baseName.replace(/\.[^.]+$/, '');
  const regex = new RegExp(rule.fileNamePattern);
  const match = regex.exec(withoutExt);
  if (!match) return null;
  const code = (match[1] ?? match[0]).trim();
  return code.length > 0 ? code : null;
}
