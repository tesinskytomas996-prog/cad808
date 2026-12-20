import fs from 'node:fs';
import path from 'node:path';
import { buildSlotCatalog, type SlotCatalogBuildResult } from './catalogValidator';
import type { AllowanceSlot, AllowanceValidationIssue, SystemAllowanceSet } from './generatedSchemas';
import {
  migrateSlotCatalogYamlToLatest,
  migrateSystemAllowanceSetYamlToLatest,
} from './migrations';

/**
 * Node.js loader katalogu slotů (`slots/*.yaml`) a matic vůlí (`systems/<id>/allowances.yaml`).
 * Oddělen od `src/data/allowances/index.ts`, aby prohlížečový bundle nikdy netahal `node:fs`.
 */

export interface SlotCatalogLoadResult extends SlotCatalogBuildResult {
  readonly directory: string;
  readonly filesLoaded: readonly string[];
}

export function loadSlotCatalogFromDir(
  slotsDir = path.resolve(process.cwd(), 'slots'),
): SlotCatalogLoadResult {
  const issues: AllowanceValidationIssue[] = [];
  const groups: Array<readonly AllowanceSlot[]> = [];
  const filesLoaded: string[] = [];

  if (!fs.existsSync(slotsDir)) {
    return {
      ok: false,
      directory: slotsDir,
      filesLoaded: [],
      catalog: { slotsById: {}, slots: [] },
      issues: [
        {
          code: 'E_SCHEMA_INVALID',
          severity: 'error',
          path: '/slotsDir',
          message_cs: `Adresář katalogu slotů neexistuje: ${slotsDir}`,
          message_en: `Slot catalog directory does not exist: ${slotsDir}`,
          hint: 'Vytvoř složku slots/ se soubory *.yaml.',
          slotId: null,
        },
      ],
    };
  }

  const files = fs
    .readdirSync(slotsDir)
    .filter((name) => /\.ya?ml$/i.test(name))
    .sort();

  for (const fileName of files) {
    const full = path.join(slotsDir, fileName);
    const text = fs.readFileSync(full, 'utf8');
    const migrated = migrateSlotCatalogYamlToLatest(text, fileName);
    if (!migrated.ok) {
      issues.push(...migrated.issues);
      continue;
    }
    groups.push(migrated.data);
    filesLoaded.push(fileName);
  }

  const built = buildSlotCatalog(groups);
  const combinedIssues = [...issues, ...built.issues];
  return {
    ok: !combinedIssues.some((i) => i.severity === 'error'),
    directory: slotsDir,
    filesLoaded,
    catalog: built.catalog,
    issues: combinedIssues,
  };
}

export type AllowanceSetLoadResult =
  | { readonly ok: true; readonly data: SystemAllowanceSet; readonly filePath: string }
  | { readonly ok: false; readonly issues: readonly AllowanceValidationIssue[]; readonly filePath: string };

export function loadProductionAllowanceSetFromFile(
  filePath: string,
): AllowanceSetLoadResult {
  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'chyba čtení';
    return {
      ok: false,
      filePath,
      issues: [
        {
          code: 'E_YAML_PARSE',
          severity: 'error',
          path: `/files/${path.basename(filePath)}`,
          message_cs: `Nelze načíst matici vůlí "${filePath}": ${msg}`,
          message_en: `Cannot read allowance set "${filePath}": ${msg}`,
          hint: 'Zkontroluj existenci souboru allowances.yaml.',
          slotId: null,
        },
      ],
    };
  }

  const migrated = migrateSystemAllowanceSetYamlToLatest(text, path.basename(filePath));
  if (!migrated.ok) {
    return { ok: false, filePath, issues: migrated.issues };
  }

  if (migrated.data.isFixture || migrated.data.systemId.toUpperCase().startsWith('TEST_')) {
    return {
      ok: false,
      filePath,
      issues: [
        {
          code: 'E_TEST_SYSTEM_IN_PROD',
          severity: 'error',
          path: `/files/${path.basename(filePath)}/isFixture`,
          message_cs: `Testovací matice "${migrated.data.systemId}" je zakázána v produkčním adresáři.`,
          message_en: `Test fixture allowance set "${migrated.data.systemId}" is forbidden in production directory.`,
          hint: 'Přesuň testovací fixtury do tests/fixtures/systems/.',
          slotId: null,
        },
      ],
    };
  }

  return { ok: true, filePath, data: migrated.data };
}

export function loadFixtureAllowanceSetFromFile(
  filePath: string,
): AllowanceSetLoadResult {
  const text = fs.readFileSync(filePath, 'utf8');
  const migrated = migrateSystemAllowanceSetYamlToLatest(text, path.basename(filePath));
  if (!migrated.ok) {
    return { ok: false, filePath, issues: migrated.issues };
  }
  return { ok: true, filePath, data: migrated.data };
}
