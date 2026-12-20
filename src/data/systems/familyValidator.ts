import { parseSystemYaml } from '../configurator/yamlParser';
import {
  familyDefinitionSchema,
  type FamilyDefinition,
  type SystemMatrixValidationIssue,
} from './generatedSchemas';

/**
 * KROK 17B (část a) — Validátor katalogu rodin systémů (`families/*.yaml`).
 * Nová rodina systémů se přidává výhradně jako YAML soubor do `families/` bez zásahu do kódu.
 */

export interface FamilyCatalog {
  readonly familiesById: Readonly<Record<string, FamilyDefinition>>;
  readonly families: readonly FamilyDefinition[];
}

export interface FamilyCatalogBuildResult {
  readonly ok: boolean;
  readonly catalog: FamilyCatalog;
  readonly issues: readonly SystemMatrixValidationIssue[];
}

function makeIssue(
  code: SystemMatrixValidationIssue['code'],
  severity: 'error' | 'warning',
  path: string,
  messageCs: string,
  messageEn: string,
  hint: string,
): SystemMatrixValidationIssue {
  return {
    code,
    severity,
    path,
    message_cs: messageCs,
    message_en: messageEn,
    hint,
  };
}

export function parseFamilyDefinitionYaml(
  yamlText: string,
  fileName = 'family.yaml',
):
  | { readonly ok: true; readonly family: FamilyDefinition }
  | { readonly ok: false; readonly issues: readonly SystemMatrixValidationIssue[] } {
  const parsedYaml = parseSystemYaml(yamlText);
  if (!parsedYaml.ok) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_YAML_PARSE',
          'error',
          `/files/${fileName}`,
          `Chyba syntaxe YAML v souboru rodiny "${fileName}": ${parsedYaml.issue.message_cs}`,
          `YAML syntax error in family file "${fileName}": ${parsedYaml.issue.message_en}`,
          parsedYaml.issue.hint,
        ),
      ],
    };
  }

  const parsedSchema = familyDefinitionSchema.safeParse(parsedYaml.data);
  if (!parsedSchema.success) {
    return {
      ok: false,
      issues: parsedSchema.error.issues.map((iss) =>
        makeIssue(
          'E_SCHEMA_INVALID',
          'error',
          `/files/${fileName}/${iss.path.map((p) => String(p)).join('/')}`,
          `Neplatná definice rodiny v "${fileName}": ${iss.message}`,
          `Invalid family definition in "${fileName}": ${iss.message}`,
          'Zkontroluj pole podle schemas/systems/family_definition.schema.json.',
        ),
      ),
    };
  }

  return { ok: true, family: parsedSchema.data };
}

export function buildFamilyCatalog(
  families: readonly FamilyDefinition[],
): FamilyCatalogBuildResult {
  const issues: SystemMatrixValidationIssue[] = [];
  const familiesById: Record<string, FamilyDefinition> = {};
  const ordered: FamilyDefinition[] = [];

  for (const fam of families) {
    if (familiesById[fam.id]) {
      issues.push(
        makeIssue(
          'E_FAMILY_DUPLICATE',
          'error',
          `/families/${fam.id}`,
          `Duplicitní definice rodiny systémů "${fam.id}".`,
          `Duplicate system family definition "${fam.id}".`,
          'Každý soubor v families/*.yaml musí mít unikátní id.',
        ),
      );
      continue;
    }
    familiesById[fam.id] = fam;
    ordered.push(fam);
  }

  return {
    ok: !issues.some((i) => i.severity === 'error'),
    catalog: {
      familiesById,
      families: ordered,
    },
    issues,
  };
}
