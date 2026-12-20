import { parseSystemYaml } from '../configurator/yamlParser';
import {
  allowanceSlotCatalogFileSchema,
  systemAllowanceSetSchema,
  type AllowanceSlot,
  type AllowanceValidationIssue,
  type SystemAllowanceEntry,
  type SystemAllowanceSet,
} from './generatedSchemas';

/**
 * KROK 17A + 17B (část a) — Verzované migrace pro katalog slotů (`v1 → v2`)
 * a matice vůlí systému (`SystemAllowanceSet`).
 * - Přechod slotů v1 → v2 doplňuje `families: []` a zachovává všechna původní pole.
 * - Přechod matice zachovává všechna zadaná data i původní poznámky.
 */

export const ALLOWANCE_SLOT_SCHEMA_VERSION = 2 as const;
export const SYSTEM_ALLOWANCE_SET_SCHEMA_VERSION = 2 as const;

export interface AllowanceMigrationStep {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly description: string;
}

export type AllowanceMigrationResult<T> =
  | {
      readonly ok: true;
      readonly data: T;
      readonly originalVersion: number;
      readonly migrated: boolean;
      readonly steps: readonly AllowanceMigrationStep[];
    }
  | {
      readonly ok: false;
      readonly issues: readonly AllowanceValidationIssue[];
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function makeIssue(
  code: AllowanceValidationIssue['code'],
  path: string,
  messageCs: string,
  messageEn: string,
  hint: string,
  slotId: string | null = null,
): AllowanceValidationIssue {
  return {
    code,
    severity: 'error',
    path,
    message_cs: messageCs,
    message_en: messageEn,
    hint,
    slotId,
  };
}

function upgradeRawSlotV1ToV2(rawSlot: unknown): unknown {
  if (!isPlainRecord(rawSlot)) {
    return rawSlot;
  }
  const slotVer = rawSlot['schemaVersion'];
  if (slotVer === 1 || slotVer === undefined) {
    return {
      ...rawSlot,
      schemaVersion: ALLOWANCE_SLOT_SCHEMA_VERSION,
      families: Array.isArray(rawSlot['families']) ? rawSlot['families'] : [],
    };
  }
  return rawSlot;
}

export function migrateSlotCatalogToLatest(
  rawInput: unknown,
  fileName = 'slots.yaml',
): AllowanceMigrationResult<readonly AllowanceSlot[]> {
  if (!isPlainRecord(rawInput)) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_SCHEMA_INVALID',
          `/files/${fileName}`,
          `Soubor katalogu slotů "${fileName}" musí být objekt YAML/JSON.`,
          `Slot catalog file "${fileName}" must be an object.`,
          'Oprav kořenovou strukturu souboru slotů.',
        ),
      ],
    };
  }

  const ver = rawInput['schemaVersion'];
  if (typeof ver !== 'number' || !Number.isInteger(ver) || ver < 1 || ver > ALLOWANCE_SLOT_SCHEMA_VERSION) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_MIGRATION_FAILED',
          `/files/${fileName}/schemaVersion`,
          `Nepodporovaná verze katalogu slotů: ${String(ver)}. Podporováno: 1..${ALLOWANCE_SLOT_SCHEMA_VERSION}.`,
          `Unsupported slot catalog schemaVersion: ${String(ver)}.`,
          `Nastav schemaVersion na ${ALLOWANCE_SLOT_SCHEMA_VERSION} (nebo 1 pro automatickou migraci).`,
        ),
      ],
    };
  }

  const steps: AllowanceMigrationStep[] = [];
  let candidate: Record<string, unknown> = { ...rawInput };

  if (ver === 1) {
    if (Array.isArray(rawInput['slots'])) {
      candidate = {
        ...rawInput,
        schemaVersion: ALLOWANCE_SLOT_SCHEMA_VERSION,
        slots: rawInput['slots'].map((slot) => upgradeRawSlotV1ToV2(slot)),
      };
    } else {
      const upgraded = upgradeRawSlotV1ToV2(rawInput);
      candidate = isPlainRecord(upgraded) ? upgraded : { ...rawInput };
    }
    steps.push({
      fromVersion: 1,
      toVersion: ALLOWANCE_SLOT_SCHEMA_VERSION,
      description: 'Migrace AllowanceSlot v1 → v2 (doplnění pole families: [] se zachováním všech původních hodnot).',
    });
  }

  const parsed = allowanceSlotCatalogFileSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((iss) =>
        makeIssue(
          'E_SCHEMA_INVALID',
          `/files/${fileName}/${iss.path.map((p) => String(p)).join('/')}`,
          `Neplatná struktura katalogu slotů v "${fileName}": ${iss.message}`,
          `Invalid slot catalog schema in "${fileName}": ${iss.message}`,
          'Zkontroluj pole podle schemas/allowances/allowance_slot.schema.json.',
        ),
      ),
    };
  }

  const slots = 'slots' in parsed.data ? parsed.data.slots : [parsed.data];
  return {
    ok: true,
    data: slots,
    originalVersion: ver,
    migrated: steps.length > 0,
    steps,
  };
}

export function migrateSlotCatalogYamlToLatest(
  yamlText: string,
  fileName = 'slots.yaml',
): AllowanceMigrationResult<readonly AllowanceSlot[]> {
  const parsedYaml = parseSystemYaml(yamlText);
  if (!parsedYaml.ok) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_YAML_PARSE',
          `/files/${fileName}`,
          `Chyba syntaxe YAML v souboru "${fileName}": ${parsedYaml.issue.message_cs}`,
          `YAML syntax error in "${fileName}": ${parsedYaml.issue.message_en}`,
          parsedYaml.issue.hint,
        ),
      ],
    };
  }
  return migrateSlotCatalogToLatest(parsedYaml.data, fileName);
}

function emptySource(): { document: null; page: null; figure_or_table: null; fileHash: null } {
  return { document: null, page: null, figure_or_table: null, fileHash: null };
}

function upgradeLegacyAllowancesMapToEntries(
  legacyAllowances: Record<string, unknown>,
): SystemAllowanceEntry[] {
  const mapping: Readonly<Record<string, string>> = {
    sashClearance_mm: 'sash.clearance',
    sashOverlap_mm: 'sash.overlap',
    glazingClearance_mm: 'glazing.edge_clearance',
    glassBite_mm: 'glass.bite',
    cornerAllowance_mm: 'mitre.cut_compensation',
  };

  const entries: SystemAllowanceEntry[] = [];
  for (const [legacyKey, rawVal] of Object.entries(legacyAllowances)) {
    const slotId = mapping[legacyKey];
    if (!slotId || !isPlainRecord(rawVal)) {
      continue;
    }
    const numVal = typeof rawVal['value'] === 'number' && Number.isFinite(rawVal['value']) ? rawVal['value'] : null;
    const rawSrc = isPlainRecord(rawVal['source']) ? rawVal['source'] : null;
    const srcDoc = rawSrc && typeof rawSrc['document'] === 'string' ? rawSrc['document'] : null;
    const pages = rawSrc && Array.isArray(rawSrc['pages']) ? rawSrc['pages'] : [];
    const firstPage = typeof pages[0] === 'number' && Number.isInteger(pages[0]) && pages[0] >= 1 ? pages[0] : null;
    const srcHash = rawSrc && typeof rawSrc['hash'] === 'string' ? rawSrc['hash'] : null;
    const note = typeof rawVal['note'] === 'string' ? rawVal['note'] : 'Migrováno ze starší definice allowances.';

    entries.push({
      id: `migrated_${legacyKey}`,
      slotId,
      side: 'all',
      value: numVal !== null ? { nominal: numVal, tolerance: null, unit: 'mm', expr: null } : null,
      applicability: {},
      provenance: {
        status: numVal !== null ? 'needs_review' : 'missing',
        source: {
          document: srcDoc,
          page: firstPage,
          figure_or_table: null,
          fileHash: srcHash,
        },
        enteredBy: null,
        enteredAt: null,
        overrideBy: null,
        note,
      },
    });
  }
  return entries;
}

export function migrateSystemAllowanceSetToLatest(
  rawInput: unknown,
  fileName = 'allowances.yaml',
): AllowanceMigrationResult<SystemAllowanceSet> {
  if (!isPlainRecord(rawInput)) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_SCHEMA_INVALID',
          `/files/${fileName}`,
          `Matice vůlí v "${fileName}" musí být objekt YAML/JSON.`,
          `Allowance set in "${fileName}" must be an object.`,
          'Zkontroluj kořenovou strukturu souboru allowances.yaml.',
        ),
      ],
    };
  }

  const ver = rawInput['schemaVersion'];
  if (typeof ver !== 'number' || !Number.isInteger(ver) || ver < 1 || ver > SYSTEM_ALLOWANCE_SET_SCHEMA_VERSION) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_MIGRATION_FAILED',
          `/files/${fileName}/schemaVersion`,
          `Nepodporovaná verze SystemAllowanceSet: ${String(ver)}. Podporováno: 1..${SYSTEM_ALLOWANCE_SET_SCHEMA_VERSION}.`,
          `Unsupported SystemAllowanceSet schemaVersion: ${String(ver)}.`,
          `Nastav schemaVersion na ${SYSTEM_ALLOWANCE_SET_SCHEMA_VERSION} (nebo 1 pro migraci).`,
        ),
      ],
    };
  }

  const steps: AllowanceMigrationStep[] = [];
  let candidate: Record<string, unknown> = { ...rawInput };

  if (ver === 1) {
    const legacyEntries =
      !Array.isArray(rawInput['entries']) && isPlainRecord(rawInput['allowances'])
        ? upgradeLegacyAllowancesMapToEntries(rawInput['allowances'])
        : Array.isArray(rawInput['entries'])
          ? rawInput['entries']
          : [];

    const existingRounding = isPlainRecord(rawInput['rounding']) ? rawInput['rounding'] : null;
    const defaultRule = (unit: 'mm' | 'deg') => ({
      step: null,
      mode: null,
      unit,
      source: emptySource(),
      note: 'Migrováno z v1 — doplnit pravidlo zaokrouhlení.',
    });

    candidate = {
      schemaVersion: SYSTEM_ALLOWANCE_SET_SCHEMA_VERSION,
      systemId: typeof rawInput['systemId'] === 'string' ? rawInput['systemId'] : 'unknown',
      systemName: typeof rawInput['systemName'] === 'string' ? rawInput['systemName'] : 'Migrovaná matice',
      isFixture: Boolean(rawInput['isFixture']),
      fixtureWarning: typeof rawInput['fixtureWarning'] === 'string' ? rawInput['fixtureWarning'] : null,
      profileMaxWidthHint_mm:
        typeof rawInput['profileMaxWidthHint_mm'] === 'number' ? rawInput['profileMaxWidthHint_mm'] : null,
      rounding: existingRounding ?? {
        cutLength: defaultRule('mm'),
        cutAngle_deg: defaultRule('deg'),
        glassSize: defaultRule('mm'),
      },
      entries: legacyEntries,
      meta: {
        migratedFrom: 1,
        migratedAt: new Date().toISOString(),
      },
    };
    steps.push({
      fromVersion: 1,
      toVersion: SYSTEM_ALLOWANCE_SET_SCHEMA_VERSION,
      description: 'Migrace SystemAllowanceSet v1 → v2 se zachováním hodnot a metadat původu.',
    });
  }

  const parsed = systemAllowanceSetSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((iss) =>
        makeIssue(
          'E_SCHEMA_INVALID',
          `/files/${fileName}/${iss.path.map((p) => String(p)).join('/')}`,
          `Neplatná matice vůlí v "${fileName}": ${iss.message}`,
          `Invalid allowance set in "${fileName}": ${iss.message}`,
          'Zkontroluj pole podle schemas/allowances/system_allowance_set.schema.json.',
        ),
      ),
    };
  }

  return {
    ok: true,
    data: parsed.data,
    originalVersion: ver,
    migrated: steps.length > 0,
    steps,
  };
}

export function migrateSystemAllowanceSetYamlToLatest(
  yamlText: string,
  fileName = 'allowances.yaml',
): AllowanceMigrationResult<SystemAllowanceSet> {
  const parsedYaml = parseSystemYaml(yamlText);
  if (!parsedYaml.ok) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_YAML_PARSE',
          `/files/${fileName}`,
          `Chyba syntaxe YAML v souboru "${fileName}": ${parsedYaml.issue.message_cs}`,
          `YAML syntax error in "${fileName}": ${parsedYaml.issue.message_en}`,
          parsedYaml.issue.hint,
        ),
      ],
    };
  }
  return migrateSystemAllowanceSetToLatest(parsedYaml.data, fileName);
}
