import type { ManufacturingCutLine } from './configuratorRules';

/**
 * Profily jednohlavé a dvouhlavé pily + konfigurovatelný export CSV/XML (KROK 12).
 *
 * VÝSLOVNĚ OZNAČENO:
 * - Výchozí CSV i XML šablony jsou označeny jako "obecný formát, ověřit pro konkrétní pilu".
 * - Neobsahují žádný vymyšlený proprietární formát konkrétního výrobce.
 * - Export je blokován u zastaralých výsledků (`stale`) a u `approximate` profilů vyžaduje výslovné potvrzení.
 */

export const GENERIC_SAW_FORMAT_NOTICE = 'obecný formát, ověřit pro konkrétní pilu';

export type SawKind = 'single-head' | 'double-head';

export interface SawMachineProfile {
  readonly id: string;
  readonly name: string;
  readonly kind: SawKind;
  readonly minAngleDeg: number;
  readonly maxAngleDeg: number;
  readonly maxLengthMm: number;
}

export const DEFAULT_SAW_PROFILES: readonly SawMachineProfile[] = [
  {
    id: 'generic-single-head',
    name: 'Obecná jednohlavá pila (neověřeno)',
    kind: 'single-head',
    minAngleDeg: 22.5,
    maxAngleDeg: 157.5,
    maxLengthMm: 6500,
  },
  {
    id: 'generic-double-head',
    name: 'Obecná dvouhlavá pila (neověřeno)',
    kind: 'double-head',
    minAngleDeg: 45,
    maxAngleDeg: 135,
    maxLengthMm: 5000,
  },
];

export interface SawOperation {
  readonly index: number;
  readonly sawKind: SawKind;
  readonly profileCode: string;
  readonly componentName: string;
  readonly lengthMm: number;
  readonly head1AngleDeg: number;
  readonly head2AngleDeg: number;
  /** U jednohlavé pily udává, že je po prvním řezu nutné otočit profil. */
  readonly flipProfileBetweenCuts: boolean;
  readonly measurementMode: 'single-stop' | 'between-heads';
  readonly approximate: boolean;
}

export function buildSawOperations(
  cutLines: readonly ManufacturingCutLine[],
  saw: SawMachineProfile,
): readonly SawOperation[] {
  const ops: SawOperation[] = [];
  let idx = 1;
  for (const line of cutLines) {
    for (let q = 0; q < line.quantity; q += 1) {
      ops.push({
        index: idx++,
        sawKind: saw.kind,
        profileCode: line.profileCode,
        componentName: line.componentName,
        lengthMm: line.outerLengthMm,
        head1AngleDeg: line.startCutAngleDeg,
        head2AngleDeg: line.endCutAngleDeg,
        flipProfileBetweenCuts: saw.kind === 'single-head',
        measurementMode: saw.kind === 'double-head' ? 'between-heads' : 'single-stop',
        approximate: line.approximate,
      });
    }
  }
  return ops;
}

export type SawFieldKey =
  | 'index'
  | 'sawKind'
  | 'profileCode'
  | 'componentName'
  | 'lengthMm'
  | 'head1AngleDeg'
  | 'head2AngleDeg'
  | 'flipProfileBetweenCuts'
  | 'approximate';

export interface CsvExportTemplate {
  readonly id: string;
  readonly label: string;
  readonly delimiter: ';' | ',';
  readonly columns: ReadonlyArray<{
    readonly header: string;
    readonly field: SawFieldKey;
  }>;
}

export const DEFAULT_GENERIC_CSV_TEMPLATE: CsvExportTemplate = {
  id: 'generic-csv',
  label: `CSV (${GENERIC_SAW_FORMAT_NOTICE})`,
  delimiter: ';',
  columns: [
    { header: 'Poradi', field: 'index' },
    { header: 'Profil', field: 'profileCode' },
    { header: 'DelkaMm', field: 'lengthMm' },
    { header: 'Hlava1Uhel', field: 'head1AngleDeg' },
    { header: 'Hlava2Uhel', field: 'head2AngleDeg' },
    { header: 'OtocitProfil', field: 'flipProfileBetweenCuts' },
    { header: 'Priblizne', field: 'approximate' },
  ],
};

export interface XmlExportTemplate {
  readonly id: string;
  readonly label: string;
  readonly rootTag: string;
  readonly itemTag: string;
  readonly fields: ReadonlyArray<{
    readonly tag: string;
    readonly field: SawFieldKey;
  }>;
}

export const DEFAULT_GENERIC_XML_TEMPLATE: XmlExportTemplate = {
  id: 'generic-xml',
  label: `XML (${GENERIC_SAW_FORMAT_NOTICE})`,
  rootTag: 'CutPlan',
  itemTag: 'Cut',
  fields: [
    { tag: 'Index', field: 'index' },
    { tag: 'Profile', field: 'profileCode' },
    { tag: 'LengthMm', field: 'lengthMm' },
    { tag: 'Head1Angle', field: 'head1AngleDeg' },
    { tag: 'Head2Angle', field: 'head2AngleDeg' },
    { tag: 'FlipProfile', field: 'flipProfileBetweenCuts' },
    { tag: 'Approximate', field: 'approximate' },
  ],
};

/**
 * Odvodí CSV šablonu ze vzorového hlavičkového řádku importního souboru pily.
 */
export function deriveCsvTemplateFromSample(
  sampleCsv: string,
  fieldMapping: Readonly<Record<string, SawFieldKey>>,
  delimiter: ';' | ',' = ';',
): CsvExportTemplate {
  const firstLine = sampleCsv.split(/\r?\n/)[0] ?? '';
  const headers = firstLine.split(delimiter).map((h) => h.trim()).filter(Boolean);
  const columns = headers
    .filter((h) => fieldMapping[h] !== undefined)
    .map((header) => ({ header, field: fieldMapping[header]! }));
  return {
    id: 'derived-csv',
    label: `Odvozená CSV šablona (${GENERIC_SAW_FORMAT_NOTICE})`,
    delimiter,
    columns,
  };
}

function getFieldValue(op: SawOperation, field: SawFieldKey): string {
  switch (field) {
    case 'index':
      return String(op.index);
    case 'sawKind':
      return op.sawKind;
    case 'profileCode':
      return op.profileCode;
    case 'componentName':
      return op.componentName;
    case 'lengthMm':
      return op.lengthMm.toFixed(2);
    case 'head1AngleDeg':
      return op.head1AngleDeg.toFixed(1);
    case 'head2AngleDeg':
      return op.head2AngleDeg.toFixed(1);
    case 'flipProfileBetweenCuts':
      return op.flipProfileBetweenCuts ? '1' : '0';
    case 'approximate':
      return op.approximate ? '1' : '0';
  }
}

export interface SawExportGuard {
  readonly isStale: boolean;
  readonly containsApproximate: boolean;
  readonly approximateConfirmed: boolean;
}

export interface GuardedExportResult {
  readonly ok: boolean;
  readonly formatNotice: string;
  readonly content?: string;
  readonly error?: string;
}

function checkExportGuard(guard: SawExportGuard): string | null {
  if (guard.isStale) {
    return 'Export je blokován: výsledky jsou zastaralé. Nejprve přepočtěte sestavu a řezný plán.';
  }
  if (guard.containsApproximate && !guard.approximateConfirmed) {
    return 'Export vyžaduje výslovné potvrzení: plán obsahuje náhradní (approximate) profily.';
  }
  return null;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportSawPlanToCsv(
  ops: readonly SawOperation[],
  template: CsvExportTemplate,
  guard: SawExportGuard,
): GuardedExportResult {
  const err = checkExportGuard(guard);
  if (err) {
    return { ok: false, formatNotice: GENERIC_SAW_FORMAT_NOTICE, error: err };
  }
  const header = template.columns.map((c) => c.header).join(template.delimiter);
  const rows = ops.map((op) =>
    template.columns.map((c) => getFieldValue(op, c.field)).join(template.delimiter),
  );
  return {
    ok: true,
    formatNotice: GENERIC_SAW_FORMAT_NOTICE,
    content: [header, ...rows].join('\n'),
  };
}

export function exportSawPlanToXml(
  ops: readonly SawOperation[],
  template: XmlExportTemplate,
  guard: SawExportGuard,
): GuardedExportResult {
  const err = checkExportGuard(guard);
  if (err) {
    return { ok: false, formatNotice: GENERIC_SAW_FORMAT_NOTICE, error: err };
  }
  const items = ops.map((op) => {
    const inner = template.fields
      .map((f) => `    <${f.tag}>${escapeXml(getFieldValue(op, f.field))}</${f.tag}>`)
      .join('\n');
    return `  <${template.itemTag}>\n${inner}\n  </${template.itemTag}>`;
  });
  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<!-- ${GENERIC_SAW_FORMAT_NOTICE} -->`,
    `<${template.rootTag}>`,
    ...items,
    `</${template.rootTag}>`,
  ].join('\n');
  return {
    ok: true,
    formatNotice: GENERIC_SAW_FORMAT_NOTICE,
    content: xml,
  };
}

export function parseCsvRoundTrip(
  csv: string,
  template: CsvExportTemplate,
): readonly Readonly<Record<string, string>>[] {
  const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];
  const headers = lines[0]!.split(template.delimiter);
  return lines.slice(1).map((line) => {
    const vals = line.split(template.delimiter);
    const row: Record<string, string> = {};
    headers.forEach((h, i) => {
      row[h] = vals[i] ?? '';
    });
    return row;
  });
}

export function parseXmlRoundTrip(
  xml: string,
  template: XmlExportTemplate,
): readonly Readonly<Record<string, string>>[] {
  const itemRegex = new RegExp(`<${template.itemTag}>([\\s\\S]*?)</${template.itemTag}>`, 'g');
  const results: Record<string, string>[] = [];
  let match = itemRegex.exec(xml);
  while (match !== null) {
    const body = match[1] ?? '';
    const obj: Record<string, string> = {};
    for (const f of template.fields) {
      const fRegex = new RegExp(`<${f.tag}>([^<]*)</${f.tag}>`);
      const fm = fRegex.exec(body);
      if (fm) {
        obj[f.tag] = fm[1] ?? '';
      }
    }
    results.push(obj);
    match = itemRegex.exec(xml);
  }
  return results;
}
