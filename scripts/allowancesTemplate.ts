import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadSlotCatalogFromDir } from '../src/data/allowances/allowancesFsLoader';
import type { SlotCatalog } from '../src/data/allowances/catalogValidator';
import type { AllowanceSlot, SystemAllowanceSet } from '../src/data/allowances/generatedSchemas';
import { loadFamilyCatalogFromDir } from '../src/data/systems/systemsFsLoader';

/**
 * KROK 17a(e) — CLI generátor prázdné šablony matice vůlí (`allowances.yaml` / CSV).
 * Všechny hodnoty jsou striktně `null` (`status: missing`). Žádné hodnoty z paměti.
 */

export function buildBlankAllowanceSetTemplate(options: {
  readonly systemId: string;
  readonly systemName: string;
  readonly familyId?: string;
  readonly catalog: SlotCatalog;
  readonly allowedSlots?: readonly AllowanceSlot[];
}): SystemAllowanceSet {
  const targetSlots =
    options.allowedSlots ??
    options.catalog.slots.filter(
      (s) => !options.familyId || s.families.length === 0 || s.families.includes(options.familyId),
    );

  return {
    schemaVersion: 2,
    systemId: options.systemId,
    systemName: options.systemName,
    isFixture: false,
    fixtureWarning: null,
    profileMaxWidthHint_mm: null,
    rounding: {
      cutLength: {
        step: null,
        mode: null,
        unit: 'mm',
        source: { document: null, page: null, figure_or_table: null, fileHash: null },
        note: `Doplnit pravidlo zaokrouhlení řezné délky pro ${options.systemName}.`,
      },
      cutAngle_deg: {
        step: null,
        mode: null,
        unit: 'deg',
        source: { document: null, page: null, figure_or_table: null, fileHash: null },
        note: `Doplnit pravidlo zaokrouhlení úhlu řezu pro ${options.systemName}.`,
      },
      glassSize: {
        step: null,
        mode: null,
        unit: 'mm',
        source: { document: null, page: null, figure_or_table: null, fileHash: null },
        note: `Doplnit pravidlo zaokrouhlení rozměru skla pro ${options.systemName}.`,
      },
    },
    entries: targetSlots.map((slot) => ({
      slotId: slot.id,
      side: 'all',
      value: null,
      applicability: {},
      provenance: {
        status: 'missing',
        source: { document: null, page: null, figure_or_table: null, fileHash: null },
        enteredBy: null,
        enteredAt: null,
        overrideBy: null,
        note: `Čeká na katalog ${options.systemName} (${slot.description_cs}).`,
      },
    })),
  };
}

export function renderAllowanceTemplateYaml(template: SystemAllowanceSet): string {
  const lines: string[] = [
    `schemaVersion: ${template.schemaVersion}`,
    `systemId: ${template.systemId}`,
    `systemName: ${JSON.stringify(template.systemName)}`,
    `isFixture: ${String(template.isFixture)}`,
    `fixtureWarning: ${template.fixtureWarning === null ? 'null' : JSON.stringify(template.fixtureWarning)}`,
    `profileMaxWidthHint_mm: null`,
    'rounding:',
  ];

  const roundingPairs = [
    ['cutLength', template.rounding.cutLength],
    ['cutAngle_deg', template.rounding.cutAngle_deg],
    ['glassSize', template.rounding.glassSize],
  ] as const;

  for (const [key, rule] of roundingPairs) {
    lines.push(`  ${key}:`);
    lines.push('    step: null');
    lines.push('    mode: null');
    lines.push(`    unit: ${rule.unit}`);
    lines.push('    source:');
    lines.push('      document: null');
    lines.push('      page: null');
    lines.push('      figure_or_table: null');
    lines.push('      fileHash: null');
    lines.push(`    note: ${JSON.stringify(rule.note)}`);
  }

  lines.push('entries:');
  for (const entry of template.entries) {
    lines.push(`  - slotId: ${entry.slotId}`);
    lines.push(`    side: ${entry.side ?? 'all'}`);
    lines.push('    value: null');
    lines.push('    applicability: {}');
    lines.push('    provenance:');
    lines.push(`      status: ${entry.provenance.status}`);
    lines.push('      source:');
    lines.push('        document: null');
    lines.push('        page: null');
    lines.push('        figure_or_table: null');
    lines.push('        fileHash: null');
    lines.push('      enteredBy: null');
    lines.push('      enteredAt: null');
    lines.push('      overrideBy: null');
    lines.push(`      note: ${JSON.stringify(entry.provenance.note)}`);
  }

  return `${lines.join('\n')}\n`;
}

export function renderAllowanceTemplateCsv(template: SystemAllowanceSet): string {
  const header = 'slotId,side,nominal,tol_minus,tol_plus,unit,page,figure_or_table,note,status,autoApprove';
  const rows = template.entries.map(
    (entry) =>
      `${entry.slotId},${entry.side ?? 'all'},,,,,,${JSON.stringify(entry.provenance.note)},missing,false`,
  );
  return `${[header, ...rows].join('\n')}\n`;
}

function getArgValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function main(): void {
  const args = process.argv.slice(2);
  const systemId = getArgValue(args, '--system') ?? 'cor70evo';
  const systemName = getArgValue(args, '--name') ?? systemId.toUpperCase();
  const familyId = getArgValue(args, '--family');
  const format = getArgValue(args, '--format') ?? 'yaml';
  const outPath = getArgValue(args, '--out');

  const slotResult = loadSlotCatalogFromDir();
  if (!slotResult.ok) {
    console.error('Chyba načtení katalogu slotů:', slotResult.issues);
    process.exit(1);
  }

  if (familyId) {
    const famResult = loadFamilyCatalogFromDir();
    if (!famResult.catalog.familiesById[familyId]) {
      console.error(`Neznámá rodina "${familyId}".`);
      process.exit(1);
    }
  }

  const template = buildBlankAllowanceSetTemplate({
    systemId,
    systemName,
    familyId,
    catalog: slotResult.catalog,
  });

  const content =
    format === 'csv'
      ? renderAllowanceTemplateCsv(template)
      : renderAllowanceTemplateYaml(template);

  if (outPath) {
    const resolved = path.resolve(process.cwd(), outPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, content, 'utf8');
    console.log(`Šablona zapsána do ${resolved} (počet slotů: ${template.entries.length}, vše null/missing).`);
  } else {
    process.stdout.write(content);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
