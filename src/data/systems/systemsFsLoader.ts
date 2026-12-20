import fs from 'node:fs';
import path from 'node:path';
import {
  loadFixtureAllowanceSetFromFile,
  loadProductionAllowanceSetFromFile,
  loadSlotCatalogFromDir,
} from '../allowances/allowancesFsLoader';
import type { SlotCatalog } from '../allowances/catalogValidator';
import type { SystemAllowanceSet } from '../allowances/generatedSchemas';
import type { SystemDefinition } from '../configurator/generatedSchemas';
import { loadSystemDefinitionFromYamlText } from '../configurator/systemValidator';
import {
  buildFamilyCatalog,
  parseFamilyDefinitionYaml,
  type FamilyCatalogBuildResult,
} from './familyValidator';
import type { FamilyDefinition, SystemMatrixValidationIssue } from './generatedSchemas';
import {
  validateMultimodalSystem,
  type MultimodalSystemValidationReport,
} from './systemMatrixValidator';

/**
 * Node.js FS loader pro `families/*.yaml` a multimodální systémy `systems/<id>/{system,allowances}.yaml`.
 * Oddělen od `src/data/systems/index.ts`, aby prohlížečový bundle nikdy netahal `node:fs`.
 */

export interface FamilyCatalogLoadResult extends FamilyCatalogBuildResult {
  readonly directory: string;
  readonly filesLoaded: readonly string[];
}

export function loadFamilyCatalogFromDir(
  familiesDir = path.resolve(process.cwd(), 'families'),
): FamilyCatalogLoadResult {
  const issues: SystemMatrixValidationIssue[] = [];
  const loadedFamilies: FamilyDefinition[] = [];
  const filesLoaded: string[] = [];

  if (!fs.existsSync(familiesDir)) {
    return {
      ok: false,
      directory: familiesDir,
      filesLoaded: [],
      catalog: { familiesById: {}, families: [] },
      issues: [
        {
          code: 'E_SYSTEM_DATA_MISSING',
          severity: 'error',
          path: '/familiesDir',
          message_cs: `Adresář rodin systémů neexistuje: ${familiesDir}`,
          message_en: `Families directory does not exist: ${familiesDir}`,
          hint: 'Vytvoř složku families/ se soubory *.yaml.',
        },
      ],
    };
  }

  const files = fs
    .readdirSync(familiesDir)
    .filter((name) => /\.ya?ml$/i.test(name))
    .sort();

  for (const fileName of files) {
    const fullPath = path.join(familiesDir, fileName);
    const text = fs.readFileSync(fullPath, 'utf8');
    const parsed = parseFamilyDefinitionYaml(text, fileName);
    if (!parsed.ok) {
      issues.push(...parsed.issues);
      continue;
    }
    loadedFamilies.push(parsed.family);
    filesLoaded.push(fileName);
  }

  const built = buildFamilyCatalog(loadedFamilies);
  const allIssues = [...issues, ...built.issues];
  return {
    ok: !allIssues.some((i) => i.severity === 'error'),
    directory: familiesDir,
    filesLoaded,
    catalog: built.catalog,
    issues: allIssues,
  };
}

export interface LoadedMultimodalSystemEntry {
  readonly systemDirName: string;
  readonly system: SystemDefinition | null;
  readonly allowanceSet: SystemAllowanceSet | null;
  readonly report: MultimodalSystemValidationReport | null;
  readonly loaderIssues: readonly SystemMatrixValidationIssue[];
}

export interface ProductionMultimodalSystemsLoadResult {
  readonly familyCatalogResult: FamilyCatalogLoadResult;
  readonly slotCatalog: SlotCatalog;
  readonly systems: readonly LoadedMultimodalSystemEntry[];
  readonly systemsById: Readonly<Record<string, LoadedMultimodalSystemEntry>>;
  readonly directoryIssues: readonly SystemMatrixValidationIssue[];
}

export function loadProductionMultimodalSystems(options?: {
  readonly systemsDir?: string;
  readonly familiesDir?: string;
  readonly slotsDir?: string;
}): ProductionMultimodalSystemsLoadResult {
  const systemsDir = options?.systemsDir ?? path.resolve(process.cwd(), 'systems');
  const familiesDir = options?.familiesDir ?? path.resolve(process.cwd(), 'families');
  const slotsDir = options?.slotsDir ?? path.resolve(process.cwd(), 'slots');

  const familyCatalogResult = loadFamilyCatalogFromDir(familiesDir);
  const slotCatalogRes = loadSlotCatalogFromDir(slotsDir);
  const directoryIssues: SystemMatrixValidationIssue[] = [...familyCatalogResult.issues];
  const systems: LoadedMultimodalSystemEntry[] = [];
  const systemsById: Record<string, LoadedMultimodalSystemEntry> = {};

  if (!fs.existsSync(systemsDir)) {
    directoryIssues.push({
      code: 'E_SYSTEM_DATA_MISSING',
      severity: 'error',
      path: '/systemsDir',
      message_cs: `Adresář systémů neexistuje: ${systemsDir}`,
      message_en: `Systems directory does not exist: ${systemsDir}`,
      hint: 'Vytvoř složku systems/<id>/system.yaml.',
    });
    return {
      familyCatalogResult,
      slotCatalog: slotCatalogRes.catalog,
      systems,
      systemsById,
      directoryIssues,
    };
  }

  const dirEntries = fs.readdirSync(systemsDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  for (const entry of dirEntries) {
    let sysPath: string | null = null;
    let allowancePath: string | null = null;
    let label = entry.name;

    if (entry.isDirectory()) {
      const candidateSys = path.join(systemsDir, entry.name, 'system.yaml');
      if (fs.existsSync(candidateSys)) {
        sysPath = candidateSys;
        const candidateAllow = path.join(systemsDir, entry.name, 'allowances.yaml');
        if (fs.existsSync(candidateAllow)) {
          allowancePath = candidateAllow;
        }
      }
    } else if (entry.isFile() && /\.ya?ml$/i.test(entry.name)) {
      sysPath = path.join(systemsDir, entry.name);
      label = entry.name;
    }

    if (!sysPath) continue;

    const sysText = fs.readFileSync(sysPath, 'utf8');
    const sysOutcome = loadSystemDefinitionFromYamlText(sysText, {
      slotCatalog: slotCatalogRes.catalog,
    });

    const sys = sysOutcome.system;
    if (sys && (sys.isFixture || sys.id.toUpperCase().startsWith('TEST_'))) {
      const fixtureErr: SystemMatrixValidationIssue = {
        code: 'E_TEST_SYSTEM_IN_PROD',
        severity: 'error',
        path: `/systems/${label}/isFixture`,
        message_cs: `Testovací fixtura "${sys.id}" je v produkčním adresáři "${systemsDir}" zakázána.`,
        message_en: `Test fixture "${sys.id}" is forbidden inside production directory "${systemsDir}".`,
        hint: 'Přesuň testovací fixtury do tests/fixtures/systems/.',
      };
      directoryIssues.push(fixtureErr);
      systems.push({
        systemDirName: label,
        system: null,
        allowanceSet: null,
        report: null,
        loaderIssues: [fixtureErr],
      });
      continue;
    }

    let allowanceSet: SystemAllowanceSet | null = null;
    const loaderIssues: SystemMatrixValidationIssue[] = [];

    if (allowancePath) {
      const allowRes = loadProductionAllowanceSetFromFile(allowancePath);
      if (allowRes.ok) {
        allowanceSet = allowRes.data;
      } else {
        for (const aIss of allowRes.issues) {
          const code: SystemMatrixValidationIssue['code'] =
            aIss.code === 'E_TEST_SYSTEM_IN_PROD'
              ? 'E_TEST_SYSTEM_IN_PROD'
              : aIss.code === 'E_YAML_PARSE'
                ? 'E_YAML_PARSE'
                : 'E_SCHEMA_INVALID';
          loaderIssues.push({
            code,
            severity: aIss.severity,
            path: aIss.path,
            message_cs: aIss.message_cs,
            message_en: aIss.message_en,
            hint: aIss.hint,
          });
          if (code === 'E_TEST_SYSTEM_IN_PROD') {
            directoryIssues.push({
              code,
              severity: aIss.severity,
              path: aIss.path,
              message_cs: aIss.message_cs,
              message_en: aIss.message_en,
              hint: aIss.hint,
            });
          }
        }
      }
    }

    const report = sys
      ? validateMultimodalSystem(sys, {
          familyCatalog: familyCatalogResult.catalog,
          slotCatalog: slotCatalogRes.catalog,
          allowanceSet,
        })
      : null;

    if (!sys) {
      for (const iss of sysOutcome.issues) {
        loaderIssues.push({
          code: iss.code === 'E_YAML_PARSE' ? 'E_YAML_PARSE' : 'E_SCHEMA_INVALID',
          severity: iss.severity,
          path: iss.path,
          message_cs: iss.message_cs,
          message_en: iss.message_en,
          hint: iss.hint,
        });
      }
    }

    const item: LoadedMultimodalSystemEntry = {
      systemDirName: label,
      system: sys,
      allowanceSet,
      report,
      loaderIssues,
    };
    systems.push(item);

    if (sys) {
      if (systemsById[sys.id]) {
        directoryIssues.push({
          code: 'E_SYSTEM_DUPLICATE_ID',
          severity: 'error',
          path: `/systems/${label}/id`,
          message_cs: `Duplicitní id systému "${sys.id}".`,
          message_en: `Duplicate system id "${sys.id}".`,
          hint: 'Každý systém musí mít unikátní id.',
        });
      } else {
        systemsById[sys.id] = item;
      }
    }
  }

  return {
    familyCatalogResult,
    slotCatalog: slotCatalogRes.catalog,
    systems,
    systemsById,
    directoryIssues,
  };
}

export function loadFixtureMultimodalSystemFromFiles(
  systemYamlPath: string,
  allowancesYamlPath: string,
  options?: { readonly familiesDir?: string; readonly slotsDir?: string },
): LoadedMultimodalSystemEntry {
  const familyCatalogResult = loadFamilyCatalogFromDir(options?.familiesDir);
  const slotCatalogRes = loadSlotCatalogFromDir(options?.slotsDir);

  const sysText = fs.readFileSync(systemYamlPath, 'utf8');
  const sysOutcome = loadSystemDefinitionFromYamlText(sysText, {
    slotCatalog: slotCatalogRes.catalog,
  });
  const allowRes = loadFixtureAllowanceSetFromFile(allowancesYamlPath);

  const allowanceSet = allowRes.ok ? allowRes.data : null;
  const loaderIssues: SystemMatrixValidationIssue[] = [];
  if (!allowRes.ok) {
    for (const iss of allowRes.issues) {
      loaderIssues.push({
        code: 'E_SCHEMA_INVALID',
        severity: iss.severity,
        path: iss.path,
        message_cs: iss.message_cs,
        message_en: iss.message_en,
        hint: iss.hint,
      });
    }
  }

  const report = sysOutcome.system
    ? validateMultimodalSystem(sysOutcome.system, {
        familyCatalog: familyCatalogResult.catalog,
        slotCatalog: slotCatalogRes.catalog,
        allowanceSet,
      })
    : null;

  return {
    systemDirName: path.basename(systemYamlPath),
    system: sysOutcome.system,
    allowanceSet,
    report,
    loaderIssues,
  };
}
