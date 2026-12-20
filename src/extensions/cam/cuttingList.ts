import type { AssemblyDocument } from '../assembly/schema';
import { deriveCuttingList, type CuttingListEntry } from '../assembly/simulationAndCam';

/**
 * Sdružený řezný plán (cutting list) z vazeb sestavy a export CSV (Krok 12 — src/extensions/cam).
 */

export interface AggregatedCuttingListRow {
  readonly profileCode: string;
  readonly lengthMm: number;
  readonly startCutAngleDeg: number;
  readonly endCutAngleDeg: number;
  readonly quantity: number;
  readonly totalLengthMm: number;
  readonly approximate: boolean;
  readonly componentIds: readonly string[];
  readonly names: readonly string[];
}

export interface CuttingListSummary {
  readonly assemblyId: string;
  readonly assemblyName: string;
  readonly rows: readonly AggregatedCuttingListRow[];
  readonly totalPieces: number;
  readonly totalLengthMm: number;
  readonly containsApproximate: boolean;
  readonly rawEntries: readonly CuttingListEntry[];
}

/**
 * Vytvoří seskupený cutting list z vazeb `miter` / `tee` v sestavě:
 * sčítá počty kusů pro shodný profil, délku a úhly řezu na obou koncích.
 */
export function buildAggregatedCuttingList(assembly: AssemblyDocument): CuttingListSummary {
  const rawEntries = deriveCuttingList(assembly);
  const grouped = new Map<
    string,
    {
      profileCode: string;
      lengthMm: number;
      startCutAngleDeg: number;
      endCutAngleDeg: number;
      quantity: number;
      approximate: boolean;
      componentIds: string[];
      names: string[];
    }
  >();

  for (const entry of rawEntries) {
    const key = [
      entry.profileCode,
      entry.lengthMm.toFixed(3),
      entry.startCutAngleDeg.toFixed(2),
      entry.endCutAngleDeg.toFixed(2),
      entry.approximate ? '1' : '0',
    ].join('|');

    const existing = grouped.get(key);
    if (existing) {
      existing.quantity += entry.quantity;
      existing.componentIds.push(entry.componentId);
      existing.names.push(entry.name);
    } else {
      grouped.set(key, {
        profileCode: entry.profileCode,
        lengthMm: entry.lengthMm,
        startCutAngleDeg: entry.startCutAngleDeg,
        endCutAngleDeg: entry.endCutAngleDeg,
        quantity: entry.quantity,
        approximate: entry.approximate,
        componentIds: [entry.componentId],
        names: [entry.name],
      });
    }
  }

  const rows: AggregatedCuttingListRow[] = [...grouped.values()]
    .map((r) => ({
      ...r,
      totalLengthMm: r.lengthMm * r.quantity,
    }))
    .sort((a, b) => a.profileCode.localeCompare(b.profileCode) || b.lengthMm - a.lengthMm);

  const totalPieces = rows.reduce((sum, r) => sum + r.quantity, 0);
  const totalLengthMm = rows.reduce((sum, r) => sum + r.totalLengthMm, 0);
  const containsApproximate = rows.some((r) => r.approximate);

  return {
    assemblyId: assembly.id,
    assemblyName: assembly.name,
    rows,
    totalPieces,
    totalLengthMm,
    containsApproximate,
    rawEntries,
  };
}

export interface CuttingListCsvOptions {
  /** Oddělovač sloupců (výchozí `;` pro české Excel nastavení). */
  readonly delimiter?: ';' | ',';
  /** Desetinný oddělovač (výchozí `,` pro české prostředí). */
  readonly decimalSeparator?: ',' | '.';
}

function escapeCsvCell(value: string, delimiter: string): string {
  if (value.includes(delimiter) || value.includes('"') || value.includes('\n')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatNum(value: number, decimals: number, decimalSeparator: ',' | '.'): string {
  const s = value.toFixed(decimals);
  return decimalSeparator === ',' ? s.replace('.', ',') : s;
}

/**
 * Exportuje řezný plán (cutting list) do CSV.
 * Obsahuje kódy profilů, délky, úhly řezu (levý/pravý), počty kusů, celkovou délku a příznak náhradního průřezu.
 */
export function exportCuttingListToCsv(
  summary: CuttingListSummary,
  options: CuttingListCsvOptions = {},
): string {
  const delimiter = options.delimiter ?? ';';
  const decimalSeparator = options.decimalSeparator ?? ',';

  const header = [
    'Kód profilu',
    'Délka (mm)',
    'Úhel začátku (°)',
    'Úhel konce (°)',
    'Počet kusů',
    'Celková délka (mm)',
    'Náhradní průřez',
    'Komponenty',
  ].join(delimiter);

  const lines = [header];
  for (const row of summary.rows) {
    lines.push(
      [
        escapeCsvCell(row.profileCode, delimiter),
        formatNum(row.lengthMm, 2, decimalSeparator),
        formatNum(row.startCutAngleDeg, 1, decimalSeparator),
        formatNum(row.endCutAngleDeg, 1, decimalSeparator),
        String(row.quantity),
        formatNum(row.totalLengthMm, 2, decimalSeparator),
        row.approximate ? 'ANO (ověřit)' : 'NE',
        escapeCsvCell(row.componentIds.join(', '), delimiter),
      ].join(delimiter),
    );
  }

  lines.push(
    [
      'CELKEM',
      '',
      '',
      '',
      String(summary.totalPieces),
      formatNum(summary.totalLengthMm, 2, decimalSeparator),
      summary.containsApproximate ? 'OBSAHUJE NÁHRADNÍ PRŮŘEZY' : 'NE',
      '',
    ].join(delimiter),
  );

  return lines.join('\n');
}
