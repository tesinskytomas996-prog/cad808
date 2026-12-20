import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadSlotCatalogFromDir } from '../src/data/allowances/allowancesFsLoader';
import type { SlotCatalog } from '../src/data/allowances/catalogValidator';
import {
  catalogAllowanceExtractionBundleSchema,
  type AllowanceCandidate,
  type AllowanceSide,
  type AllowanceUnit,
  type AllowanceValidationIssue,
  type SystemAllowanceEntry,
  type SystemAllowanceSet,
} from '../src/data/allowances/generatedSchemas';
import { promoteApprovedCandidatesToAllowanceSet } from '../src/data/allowances/reviewWorkflow';
import { validateSystemAllowanceSet } from '../src/data/allowances/setValidator';
import { buildBlankAllowanceSetTemplate, renderAllowanceTemplateYaml } from './allowancesTemplate';

/**
 * KROK 17a(c, d) — CLI importér CSV a revidovaného extrakčního balíčku do `SystemAllowanceSet`.
 * Striktně zakazuje automatické schválení (`E_AUTO_APPROVAL_FORBIDDEN`):
 * - CSV záznamy vždy vstupují ve stavu `needs_review` (nikdy `verified`),
 * - extrakční balíček přepíše pouze položky s `reviewStatus: 'approved'` podepsané lidským recenzentem.
 */

export interface AllowanceCsvImportResult {
  readonly ok: boolean;
  readonly allowanceSet: SystemAllowanceSet | null;
  readonly issues: readonly AllowanceValidationIssue[];
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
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
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else if (ch !== undefined) {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function parseOptionalNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const normalized = raw.trim().replace(',', '.');
  if (!normalized || normalized.toLowerCase() === 'null') return null;
  const num = Number(normalized);
  return Number.isFinite(num) ? num : Number.NaN;
}

function toAllowanceSide(raw: string | undefined): AllowanceSide {
  switch (raw) {
    case 'top':
    case 'bottom':
    case 'left':
    case 'right':
    case 'hinge_side':
    case 'lock_side':
    case 'all':
      return raw;
    default:
      return 'all';
  }
}

function toAllowanceUnit(raw: string | undefined): AllowanceUnit {
  switch (raw) {
    case 'deg':
    case 'kg':
    case 'm2':
    case 'pct':
    case 'pcs':
      return raw;
    default:
      return 'mm';
  }
}

export function importAllowanceCsvText(options: {
  readonly csvText: string;
  readonly systemId: string;
  readonly systemName: string;
  readonly documentName: string;
  readonly catalog: SlotCatalog;
  readonly isFixture?: boolean;
}): AllowanceCsvImportResult {
  const lines = options.csvText
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return {
      ok: false,
      allowanceSet: null,
      issues: [
        {
          code: 'E_CSV_INVALID',
          severity: 'error',
          path: '/csv',
          message_cs: 'CSV vstup musí obsahovat hlavičku a alespoň jeden řádek dat.',
          message_en: 'CSV input must contain header and at least one data row.',
          hint: 'Použij šablonu vygenerovanou skriptem allowances:template.',
          slotId: null,
        },
      ],
    };
  }

  const headerLine = lines[0] ?? '';
  const headers = splitCsvLine(headerLine);
  const colIdx = (name: string): number => headers.indexOf(name);

  const slotIdx = colIdx('slotId');
  if (slotIdx < 0) {
    return {
      ok: false,
      allowanceSet: null,
      issues: [
        {
          code: 'E_CSV_INVALID',
          severity: 'error',
          path: '/csv/header',
          message_cs: 'CSV hlavička neobsahuje povinný sloupec "slotId".',
          message_en: 'CSV header is missing required column "slotId".',
          hint: 'Očekávané sloupce: slotId,side,nominal,tol_minus,tol_plus,unit,page,figure_or_table,note,status,autoApprove',
          slotId: null,
        },
      ],
    };
  }

  const base = buildBlankAllowanceSetTemplate({
    systemId: options.systemId,
    systemName: options.systemName,
    catalog: options.catalog,
    allowedSlots: [],
  });

  const issues: AllowanceValidationIssue[] = [];
  const entries: SystemAllowanceEntry[] = [];

  for (let rowNum = 1; rowNum < lines.length; rowNum += 1) {
    const rowLine = lines[rowNum];
    if (!rowLine) continue;
    const cols = splitCsvLine(rowLine);
    const get = (colName: string): string | undefined => {
      const idx = colIdx(colName);
      return idx >= 0 ? cols[idx] : undefined;
    };

    const slotId = (get('slotId') ?? '').trim();
    const autoApprove = (get('autoApprove') ?? '').trim().toLowerCase();
    const requestedStatus = (get('status') ?? '').trim().toLowerCase();

    if (autoApprove === 'true' || autoApprove === '1' || autoApprove === 'yes' || requestedStatus === 'verified') {
      issues.push({
        code: 'E_AUTO_APPROVAL_FORBIDDEN',
        severity: 'error',
        path: `/csv/row/${rowNum}`,
        message_cs: `Řádek ${rowNum} CSV (slot "${slotId}") se pokouší o automatické schválení nebo přímý stav "verified" — zakázáno.`,
        message_en: `CSV row ${rowNum} (slot "${slotId}") attempts auto-approval or direct "verified" status.`,
        hint: 'Import z CSV smí vytvářet pouze záznamy ve stavu "needs_review" nebo "missing".',
        slotId: slotId || null,
      });
      continue;
    }

    const nominal = parseOptionalNumber(get('nominal'));
    if (nominal !== null && Number.isNaN(nominal)) {
      issues.push({
        code: 'E_CSV_INVALID',
        severity: 'error',
        path: `/csv/row/${rowNum}/nominal`,
        message_cs: `Řádek ${rowNum} (slot "${slotId}") obsahuje neplatné číslo nominal: "${get('nominal') ?? ''}".`,
        message_en: `Invalid nominal number in CSV row ${rowNum}.`,
        hint: 'Zadej platné číslo nebo nech pole prázdné pro missing.',
        slotId: slotId || null,
      });
      continue;
    }

    const tolMinus = parseOptionalNumber(get('tol_minus'));
    const tolPlus = parseOptionalNumber(get('tol_plus'));
    const pageRaw = parseOptionalNumber(get('page'));
    const page = pageRaw !== null && Number.isInteger(pageRaw) && pageRaw >= 1 ? pageRaw : null;
    const figureOrTable = (get('figure_or_table') ?? '').trim() || null;
    const note = (get('note') ?? '').trim() || 'Importováno z CSV — čeká na lidskou revizi.';

    entries.push({
      slotId,
      side: toAllowanceSide(get('side')),
      value:
        nominal === null
          ? null
          : {
              nominal,
              tolerance:
                tolMinus !== null && tolPlus !== null && !Number.isNaN(tolMinus) && !Number.isNaN(tolPlus)
                  ? { minus: tolMinus, plus: tolPlus }
                  : null,
              unit: toAllowanceUnit(get('unit')),
              expr: null,
            },
      applicability: {},
      provenance: {
        status: nominal === null ? 'missing' : 'needs_review',
        source: {
          document: nominal === null ? null : options.documentName,
          page,
          figure_or_table: figureOrTable,
          fileHash: null,
        },
        enteredBy: null,
        enteredAt: null,
        overrideBy: null,
        note,
      },
    });
  }

  const candidateSet: SystemAllowanceSet = {
    ...base,
    isFixture: options.isFixture ?? false,
    fixtureWarning: options.isFixture ? 'TEST FIXTURE' : null,
    entries,
  };

  const validation = validateSystemAllowanceSet(candidateSet, options.catalog);
  const combinedIssues = [...issues, ...validation.issues];
  const hasBlockingImportErrors = issues.some((i) => i.severity === 'error');

  return {
    ok: !hasBlockingImportErrors && validation.ok,
    allowanceSet: candidateSet,
    issues: combinedIssues,
  };
}

function getArgValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function main(): void {
  const args = process.argv.slice(2);
  const inputPath = getArgValue(args, '--in');
  const systemId = getArgValue(args, '--system') ?? 'cor70evo';
  const systemName = getArgValue(args, '--name') ?? systemId.toUpperCase();
  const docName = getArgValue(args, '--doc') ?? (inputPath ? path.basename(inputPath) : 'catalog_import');
  const outPath = getArgValue(args, '--out');

  if (!inputPath) {
    console.error(
      'Použití: npm run allowances:import -- --in <cesta.csv|bundle.json> --system <id> [--name <název>] [--doc <dokument>] [--out <výstup.yaml>]',
    );
    process.exit(2);
  }

  const resolvedIn = path.resolve(process.cwd(), inputPath);
  const raw = fs.readFileSync(resolvedIn, 'utf8');
  const slotResult = loadSlotCatalogFromDir();
  if (!slotResult.ok) {
    console.error('Chyba načtení katalogu slotů:', slotResult.issues);
    process.exit(1);
  }

  let resultingSet: SystemAllowanceSet | null = null;
  const allIssues: AllowanceValidationIssue[] = [];

  if (inputPath.toLowerCase().endsWith('.json')) {
    const parsed = catalogAllowanceExtractionBundleSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      console.error('Neplatný extrakční balíček:', parsed.error.issues);
      process.exit(1);
    }
    const base = buildBlankAllowanceSetTemplate({
      systemId,
      systemName,
      catalog: slotResult.catalog,
    });
    const candidatesById: Record<string, AllowanceCandidate> = {};
    for (const c of parsed.data.candidates) {
      candidatesById[c.candidateId] = c;
    }
    const promoted = promoteApprovedCandidatesToAllowanceSet(
      base,
      parsed.data.reviewQueue,
      candidatesById,
      slotResult.catalog,
      parsed.data.fileHash,
    );
    resultingSet = promoted.updatedSet;
    allIssues.push(...promoted.issues);
    console.log(
      `Extrakční balíček: zapsáno schválených=${promoted.promotedCount}, přeskočeno neschválených=${promoted.skippedPendingCount}.`,
    );
  } else {
    const imported = importAllowanceCsvText({
      csvText: raw,
      systemId,
      systemName,
      documentName: docName,
      catalog: slotResult.catalog,
    });
    resultingSet = imported.allowanceSet;
    allIssues.push(...imported.issues);
  }

  for (const iss of allIssues) {
    const prefix = iss.severity === 'error' ? 'CHYBA' : 'VAROVÁNÍ';
    console.error(`[${prefix} ${iss.code}] ${iss.path}: ${iss.message_cs}`);
  }

  if (resultingSet && outPath) {
    const resolvedOut = path.resolve(process.cwd(), outPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, renderAllowanceTemplateYaml(resultingSet), 'utf8');
    console.log(`Výstupní matice uložena do ${resolvedOut}.`);
  }

  if (allIssues.some((i) => i.severity === 'error')) {
    process.exit(1);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
