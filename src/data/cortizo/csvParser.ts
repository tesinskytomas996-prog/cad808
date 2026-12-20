import type { ValidationIssue } from '../errors';
import {
  PROFILE_SCHEMA_VERSION,
  profileRecordSchema,
  type ProfileRecord,
} from './schema';

export interface RawCortizoRow {
  readonly rowNumber: number;
  readonly code: string;
  readonly category: string;
  readonly descriptionCs: string;
  readonly descriptionEs: string;
  readonly weightRaw: string;
  readonly surfaceRaw: string;
  readonly note: string;
}

export type ProfileLoadResult =
  | {
      readonly ok: true;
      readonly records: readonly ProfileRecord[];
      readonly skippedRows: number;
      readonly warnings: readonly ValidationIssue[];
    }
  | {
      readonly ok: false;
      readonly records: readonly ProfileRecord[];
      readonly errors: readonly ValidationIssue[];
      readonly skippedRows: number;
    };

/**
 * Zparsuje české číslo s mezerou (včetně pevné mezery NBSP / narrow NBSP) jako oddělovačem tisíců
 * a desetinnou čárkou (např. "1 028,70" -> 1028.7).
 */
export function parseCzechNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/[\s\u00A0\u202F]+/g, '').replace(',', '.');
  if (!cleaned) {
    return null;
  }
  const value = Number(cleaned);
  return Number.isFinite(value) ? value : null;
}

/**
 * Rozdělí kategorii tvaru "COR 60 – Okenní rám" (podporuje –, — i -) na { system, type }.
 */
export function splitCategory(category: string): { readonly system: string; readonly type: string } {
  const trimmed = category.trim();
  const match = trimmed.split(/\s+[–—-]\s+/);
  if (match.length >= 2) {
    return {
      system: match[0]?.trim() || trimmed,
      type: match.slice(1).join(' – ').trim() || 'Nezařazeno',
    };
  }
  return {
    system: trimmed,
    type: 'Nezařazeno',
  };
}

/**
 * Vytáhne volitelnou hloubku (mm) a PTM (mm) z poznámky (např. "Hloubka 60 mm, PTM 24 mm").
 * Pokud u PTM hodnota v mm chybí, ponechá undefined (nic nehádá).
 */
export function parseNoteDimensions(note: string): {
  readonly depthMm?: number;
  readonly ptmMm?: number;
} {
  const depthMatch = /[Hh]loubka\s+(\d+(?:[.,]\d+)?)\s*mm/i.exec(note);
  const ptmMatch = /PTM\s*(\d+(?:[.,]\d+)?)\s*mm/i.exec(note);

  const depthMm = depthMatch?.[1] ? Number(depthMatch[1].replace(',', '.')) : undefined;
  const ptmMm = ptmMatch?.[1] ? Number(ptmMatch[1].replace(',', '.')) : undefined;

  return {
    ...(depthMm !== undefined && Number.isFinite(depthMm) ? { depthMm } : {}),
    ...(ptmMm !== undefined && Number.isFinite(ptmMm) ? { ptmMm } : {}),
  };
}

function splitCsvLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function detectDelimiter(headerLine: string): string {
  const semicolons = (headerLine.match(/;/g) ?? []).length;
  const commas = (headerLine.match(/,/g) ?? []).length;
  return semicolons > commas ? ';' : ',';
}

/**
 * Přeskočí první 3 titulkové řádky, přečte hlavičku (4. řádek) a přeskočí souhrnný řádek "CELKEM".
 */
export function parseCortizoCsvRows(csvText: string): {
  readonly rows: RawCortizoRow[];
  readonly skippedRows: number;
} {
  const allLines = csvText.replace(/^\uFEFF/, '').split(/\r?\n/);
  const rows: RawCortizoRow[] = [];
  let skippedRows = 0;

  // První 3 řádky jsou titulek, 4. řádek (index 3) je hlavička
  const headerIndex = allLines.length >= 4 ? 3 : 0;
  const headerLine = allLines[headerIndex] ?? '';
  const delimiter = detectDelimiter(headerLine);
  skippedRows += headerIndex + 1;

  for (let i = headerIndex + 1; i < allLines.length; i += 1) {
    const rawLine = allLines[i] ?? '';
    if (!rawLine.trim()) {
      skippedRows += 1;
      continue;
    }

    const cells = splitCsvLine(rawLine, delimiter);
    const firstCell = (cells[0] ?? '').trim();
    const joinedUpper = rawLine.toUpperCase();

    // Souhrnný řádek "CELKEM" se nepočítá jako profil
    if (
      firstCell.toUpperCase().includes('CELKEM') ||
      (joinedUpper.includes('CELKEM') && !/\d/.test(firstCell))
    ) {
      skippedRows += 1;
      continue;
    }

    rows.push({
      rowNumber: i + 1,
      code: firstCell,
      category: cells[1] ?? '',
      descriptionCs: cells[2] ?? '',
      descriptionEs: cells[3] ?? '',
      weightRaw: cells[4] ?? '',
      surfaceRaw: cells[5] ?? '',
      note: cells[6] ?? '',
    });
  }

  return { rows, skippedRows };
}

/**
 * Result-typový loader: nikdy nevyhazuje neošetřenou výjimku, vrací validované záznamy nebo seznam chyb.
 */
export function loadCortizoProfilesFromCsv(csvText: string): ProfileLoadResult {
  try {
    const { rows, skippedRows } = parseCortizoCsvRows(csvText);
    const records: ProfileRecord[] = [];
    const errors: ValidationIssue[] = [];
    const seenCodes = new Map<string, number>();

    for (const row of rows) {
      const prefix = `rows[${row.rowNumber}]`;

      if (!row.code) {
        errors.push({
          path: `${prefix}.code`,
          code: 'custom',
          message: `Řádek ${row.rowNumber}: chybí kód profilu.`,
        });
        continue;
      }

      const prevRow = seenCodes.get(row.code);
      if (prevRow !== undefined) {
        errors.push({
          path: `${prefix}.code`,
          code: 'custom',
          message: `Řádek ${row.rowNumber}: duplicitní kód profilu "${row.code}" (již definován na řádku ${prevRow}).`,
        });
        continue;
      }
      seenCodes.set(row.code, row.rowNumber);

      const weightGPerM = parseCzechNumber(row.weightRaw);
      if (weightGPerM === null) {
        errors.push({
          path: `${prefix}.weightGPerM`,
          code: 'invalid_number',
          message: `Řádek ${row.rowNumber} (${row.code}): chybějící nebo neplatná hmotnost "${row.weightRaw}".`,
        });
        continue;
      }

      const surfaceDm2PerM = parseCzechNumber(row.surfaceRaw);
      if (surfaceDm2PerM === null) {
        errors.push({
          path: `${prefix}.surfaceDm2PerM`,
          code: 'invalid_number',
          message: `Řádek ${row.rowNumber} (${row.code}): chybějící nebo neplatný povrch "${row.surfaceRaw}".`,
        });
        continue;
      }

      const { system, type } = splitCategory(row.category);
      const dims = parseNoteDimensions(row.note);

      const candidate = {
        schemaVersion: PROFILE_SCHEMA_VERSION,
        code: row.code,
        category: row.category,
        system,
        type,
        descriptionCs: row.descriptionCs,
        descriptionEs: row.descriptionEs,
        weightGPerM,
        surfaceDm2PerM,
        ...(dims.depthMm !== undefined ? { depthMm: dims.depthMm } : {}),
        ...(dims.ptmMm !== undefined ? { ptmMm: dims.ptmMm } : {}),
        note: row.note,
      };

      const parsed = profileRecordSchema.safeParse(candidate);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          errors.push({
            path: `${prefix}.${issue.path.join('.')}`,
            code: issue.code,
            message: `Řádek ${row.rowNumber} (${row.code}): ${issue.message}`,
          });
        }
        continue;
      }

      records.push(parsed.data);
    }

    if (errors.length > 0) {
      return { ok: false, records, errors, skippedRows };
    }

    return { ok: true, records, skippedRows, warnings: [] };
  } catch (err) {
    return {
      ok: false,
      records: [],
      skippedRows: 0,
      errors: [
        {
          path: 'csv',
          code: 'parse_error',
          message: err instanceof Error ? err.message : 'Neočekávaná chyba při čtení CSV.',
        },
      ],
    };
  }
}
