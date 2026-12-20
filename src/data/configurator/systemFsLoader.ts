import fs from 'node:fs';
import path from 'node:path';
import type { ConfiguratorValidationIssue, SystemDefinition } from './generatedSchemas';
import {
  loadSystemDefinitionFromYamlText,
  type SystemValidationOptions,
  type SystemValidationOutcome,
} from './systemValidator';

/**
 * Node.js loader pro produkční adresář `systems/` (podporuje `systems/*.yaml` i `systems/<id>/system.yaml`)
 * a oddělený fixture loader. Produkční loader striktně odmítá jakoukoli testovací fixturu (`isFixture: true` nebo `TEST_*`).
 */

export interface LoadedSystemFileResult {
  readonly fileName: string;
  readonly outcome: SystemValidationOutcome;
}

export interface ProductionSystemsLoadResult {
  readonly directory: string;
  readonly loaded: readonly LoadedSystemFileResult[];
  readonly systemsById: Readonly<Record<string, SystemValidationOutcome>>;
  readonly directoryIssues: readonly ConfiguratorValidationIssue[];
}

function collectSystemYamlFiles(systemsDir: string): string[] {
  const results: string[] = [];
  const entries = fs.readdirSync(systemsDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const full = path.join(systemsDir, entry.name);
    if (entry.isFile() && /\.ya?ml$/i.test(entry.name) && entry.name !== 'allowances.yaml') {
      results.push(full);
    } else if (entry.isDirectory()) {
      const nestedSystem = path.join(full, 'system.yaml');
      if (fs.existsSync(nestedSystem)) {
        results.push(nestedSystem);
      }
    }
  }
  return results;
}

export function loadProductionCortizoSystems(
  systemsDir = path.resolve(process.cwd(), 'systems'),
  options: SystemValidationOptions = {},
): ProductionSystemsLoadResult {
  const directoryIssues: ConfiguratorValidationIssue[] = [];
  const loaded: LoadedSystemFileResult[] = [];
  const systemsById: Record<string, SystemValidationOutcome> = {};

  if (!fs.existsSync(systemsDir)) {
    directoryIssues.push({
      code: 'E_SYSTEM_DATA_MISSING',
      severity: 'error',
      path: '/systemsDir',
      message_cs: `Adresář systémů neexistuje: ${systemsDir}`,
      message_en: `Systems directory does not exist: ${systemsDir}`,
      hint: 'Vytvoř složku systems/ se soubory system.yaml nebo *.yaml.',
    });
    return { directory: systemsDir, loaded, systemsById, directoryIssues };
  }

  const files = collectSystemYamlFiles(systemsDir);

  for (const fullPath of files) {
    const fileName = path.relative(systemsDir, fullPath).replace(/\\/g, '/');
    let text: string;
    try {
      text = fs.readFileSync(fullPath, 'utf8');
    } catch (err) {
      const detail = err instanceof Error ? err.message : 'chyba čtení souboru';
      const issue: ConfiguratorValidationIssue = {
        code: 'E_YAML_PARSE',
        severity: 'error',
        path: `/files/${fileName}`,
        message_cs: `Soubor "${fileName}" nelze přečíst: ${detail}.`,
        message_en: `Cannot read file "${fileName}": ${detail}.`,
        hint: 'Zkontroluj oprávnění ke čtení.',
      };
      loaded.push({
        fileName,
        outcome: {
          ok: false,
          validSchema: false,
          system: null,
          approximate: true,
          hasMissingSystemData: true,
          missingFieldPaths: [],
          systemHash: null,
          issues: [issue],
        },
      });
      continue;
    }

    const outcome = loadSystemDefinitionFromYamlText(text, options);
    const sys: SystemDefinition | null = outcome.system;

    if (sys && (sys.isFixture || sys.id.toUpperCase().startsWith('TEST_'))) {
      const fixtureErr: ConfiguratorValidationIssue = {
        code: 'E_TEST_SYSTEM_IN_PROD',
        severity: 'error',
        path: `/files/${fileName}/isFixture`,
        message_cs: `Testovací systém "${sys.id}" v produkčním adresáři "${systemsDir}" je zakázán.`,
        message_en: `Test fixture system "${sys.id}" is forbidden inside production directory "${systemsDir}".`,
        hint: 'Přesuň testovací fixtury do tests/fixtures/systems/.',
      };
      directoryIssues.push(fixtureErr);
      loaded.push({
        fileName,
        outcome: {
          ...outcome,
          ok: false,
          system: null,
          issues: [fixtureErr, ...outcome.issues],
        },
      });
      continue;
    }

    if (sys) {
      if (systemsById[sys.id]) {
        const dupErr: ConfiguratorValidationIssue = {
          code: 'E_SYSTEM_DUPLICATE_ID',
          severity: 'error',
          path: `/files/${fileName}/id`,
          message_cs: `Duplicitní id systému "${sys.id}" v souboru "${fileName}".`,
          message_en: `Duplicate system id "${sys.id}" in file "${fileName}".`,
          hint: 'Každý soubor v systems/ musí mít unikátní id.',
        };
        directoryIssues.push(dupErr);
        loaded.push({
          fileName,
          outcome: {
            ...outcome,
            ok: false,
            issues: [dupErr, ...outcome.issues],
          },
        });
        continue;
      }
      systemsById[sys.id] = outcome;
    }

    loaded.push({ fileName, outcome });
  }

  return { directory: systemsDir, loaded, systemsById, directoryIssues };
}

export function loadFixtureSystemFromFile(
  fixtureYamlPath: string,
  options: SystemValidationOptions = {},
): SystemValidationOutcome {
  try {
    const text = fs.readFileSync(fixtureYamlPath, 'utf8');
    return loadSystemDefinitionFromYamlText(text, options);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'chyba čtení fixtury';
    return {
      ok: false,
      validSchema: false,
      system: null,
      approximate: true,
      hasMissingSystemData: true,
      missingFieldPaths: [],
      systemHash: null,
      issues: [
        {
          code: 'E_YAML_PARSE',
          severity: 'error',
          path: '/fixtureFile',
          message_cs: `Fixturu "${fixtureYamlPath}" nelze přečíst: ${detail}.`,
          message_en: `Cannot read fixture "${fixtureYamlPath}": ${detail}.`,
          hint: 'Ověř cestu k testovací fixtuře.',
        },
      ],
    };
  }
}
