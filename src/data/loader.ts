import { formatZodIssues, type ValidationIssue } from './errors';
import { migrateDocumentToLatest, type MigrationStepReport } from './migrations';
import { cadDocumentSchema, SCHEMA_VERSION, type CadDocument } from './schema';

export type { ValidationIssue } from './errors';
export type { MigrationStepReport } from './migrations';

export interface LoadSuccess<T> {
  readonly ok: true;
  readonly data: T;
  readonly originalVersion: number;
  readonly migrated: boolean;
  readonly migrationSteps: readonly MigrationStepReport[];
}

export interface LoadFailure {
  readonly ok: false;
  readonly errors: readonly ValidationIssue[];
}

export type LoadResult<T> = LoadSuccess<T> | LoadFailure;

/**
 * Validuje dokument přímo proti aktuální verzi schématu (bez spuštění migrací).
 */
export function validateCadDocument(input: unknown): LoadResult<CadDocument> {
  const parsed = cadDocumentSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: formatZodIssues(parsed.error),
    };
  }
  return {
    ok: true,
    data: parsed.data,
    originalVersion: SCHEMA_VERSION,
    migrated: false,
    migrationSteps: [],
  };
}

/**
 * Načte JSON řetězec, automaticky provede migraci starších verzí (např. v1 → v2)
 * a výsledek validuje proti aktuálnímu Zod schématu se srozumitelnými chybami.
 */
export function loadModelFromJson(rawJson: string): LoadResult<CadDocument> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawJson);
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'Neplatná syntaxe JSON';
    return {
      ok: false,
      errors: [{ path: 'json', code: 'invalid_json', message: `Chyba parsování JSON: ${detail}` }],
    };
  }

  const migrated = migrateDocumentToLatest(decoded);
  if (!migrated.ok) {
    return migrated;
  }

  const parsed = cadDocumentSchema.safeParse(migrated.data);
  if (!parsed.success) {
    return {
      ok: false,
      errors: formatZodIssues(parsed.error),
    };
  }

  return {
    ok: true,
    data: parsed.data,
    originalVersion: migrated.originalVersion,
    migrated: migrated.migrated,
    migrationSteps: migrated.steps,
  };
}

export function serializeModelToJson(doc: CadDocument): string {
  return JSON.stringify(doc, null, 2);
}

export function updateParameterValue(
  doc: CadDocument,
  paramName: string,
  nextValue: number,
): LoadResult<CadDocument> {
  const existing = doc.parameters[paramName];
  if (!existing) {
    return {
      ok: false,
      errors: [{ path: `parameters.${paramName}`, message: `Neznámý parametr "${paramName}".` }],
    };
  }

  const candidate: CadDocument = {
    ...doc,
    parameters: {
      ...doc.parameters,
      [paramName]: {
        ...existing,
        value: nextValue,
      },
    },
  };

  return validateCadDocument(candidate);
}
