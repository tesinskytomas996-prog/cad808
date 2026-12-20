import {
  systemDefinitionSchema,
  windowConfigSchema,
  type ConfiguratorValidationIssue,
  type SystemDefinition,
  type WindowConfig,
} from './generatedSchemas';

/**
 * KROK 17 + 17B (část a) — Verzované migrace pro `SystemDefinition` (v1 → v2 → v3) a `WindowConfig` (v1 → v2).
 * Čisté, idempotentní transformace bez `any`, `as unknown as` nebo `!`.
 */

export const CONFIGURATOR_SYSTEM_SCHEMA_VERSION = 3 as const;
export const CONFIGURATOR_WINDOW_SCHEMA_VERSION = 2 as const;

export interface ConfiguratorMigrationStep {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly description: string;
}

export type ConfiguratorMigrationResult<T> =
  | {
      readonly ok: true;
      readonly data: T;
      readonly originalVersion: number;
      readonly migrated: boolean;
      readonly steps: readonly ConfiguratorMigrationStep[];
    }
  | {
      readonly ok: false;
      readonly issues: readonly ConfiguratorValidationIssue[];
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function makeIssue(
  code: ConfiguratorValidationIssue['code'],
  path: string,
  messageCs: string,
  messageEn: string,
  hint = '',
): ConfiguratorValidationIssue {
  return {
    code,
    severity: 'error',
    path,
    message_cs: messageCs,
    message_en: messageEn,
    hint,
  };
}

function toNullSource(): { document: null; pages: number[]; hash: null } {
  return { document: null, pages: [], hash: null };
}

function toNullableNumber(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 ? val : null;
}

function mapLegacyFamilyId(rawFamily: unknown): string {
  if (typeof rawFamily !== 'string' || rawFamily.trim().length === 0) {
    return 'window_turn_tilt';
  }
  const normalized = rawFamily.trim();
  const legacyMap: Readonly<Record<string, string>> = {
    okno: 'window_turn_tilt',
    dvere: 'door_hinged',
    posuvny: 'sliding',
    zdvizne_posuvny: 'lift_slide',
    skladaci: 'folding',
  };
  return legacyMap[normalized] ?? normalized;
}

function migrateSystemV1ToV3(raw: Record<string, unknown>): Record<string, unknown> {
  const idRaw =
    typeof raw['id'] === 'string' && raw['id'].trim()
      ? raw['id'].trim()
      : typeof raw['systemCode'] === 'string'
        ? raw['systemCode'].trim()
        : 'unknown_system';
  const nameRaw =
    typeof raw['name'] === 'string' && raw['name'].trim()
      ? raw['name'].trim()
      : typeof raw['label'] === 'string'
        ? raw['label'].trim()
        : idRaw;
  const family = mapLegacyFamilyId(raw['family']);

  const frameCode = typeof raw['frameProfileCode'] === 'string' ? raw['frameProfileCode'] : null;
  const transomCode = typeof raw['transomProfileCode'] === 'string' ? raw['transomProfileCode'] : null;

  const profileRoles: Record<string, unknown[]> = {};
  if (frameCode) {
    profileRoles['frame'] = [
      {
        code: frameCode,
        usage: 'obvodový rám (migrováno z v1)',
        side: 'both',
        cutOrientation: 'outer_up',
        requiredFaceRefs: ['REF_MITER_OUTER', 'REF_MITER_INNER'],
        note: 'Migrováno z pravidla v1 — ověřit proti knihovně a katalogu.',
      },
    ];
  }
  if (transomCode) {
    profileRoles['transom'] = [
      {
        code: transomCode,
        usage: 'příčník (migrováno z v1)',
        side: 'both',
        cutOrientation: 'outer_up',
        requiredFaceRefs: ['REF_INNER'],
        note: 'Migrováno z pravidla v1 — ověřit proti knihovně a katalogu.',
      },
    ];
  }

  return {
    schemaVersion: CONFIGURATOR_SYSTEM_SCHEMA_VERSION,
    id: idRaw,
    name: nameRaw,
    family,
    variant: typeof raw['variant'] === 'string' ? raw['variant'] : null,
    version: typeof raw['version'] === 'string' && raw['version'] ? raw['version'] : '1.0.0-migrated',
    isFixture: Boolean(raw['isFixture']),
    catalogStatus: Boolean(raw['isFixture']) ? 'fixture' : 'unverified_awaiting_catalog',
    purposeNote:
      typeof raw['purposeNote'] === 'string'
        ? raw['purposeNote']
        : 'Migrováno z definice v1; ověřit proti katalogu Cortizo.',
    source: toNullSource(),
    frameDepth_mm: toNullableNumber(raw['frameDepth_mm']),
    sashDepth_mm: toNullableNumber(raw['sashDepth_mm']),
    profileRoles,
    allowanceSetRef: `systems/${idRaw}/allowances.yaml`,
    stockLength_mm: {
      value: toNullableNumber(raw['stockLengthMm']),
      source: toNullSource(),
      note: 'Doplnit z katalogu.',
    },
    sawKerf_mm: {
      value: toNullableNumber(raw['sawKerfMm']),
      source: toNullSource(),
      note: 'Doplnit dle pily / katalogu.',
    },
    constraints: {
      minWidth_mm: null,
      maxWidth_mm: null,
      minHeight_mm: null,
      maxHeight_mm: null,
      minSashWidth_mm: null,
      maxSashWidth_mm: null,
      minSashHeight_mm: null,
      maxSashHeight_mm: null,
      maxSashWeight_kg: null,
      maxGlassArea_m2: null,
      maxGlassWidth_mm: null,
      maxGlassHeight_mm: null,
      minGlassThickness_mm: null,
      maxGlassThickness_mm: null,
    },
    expressions: isPlainRecord(raw['expressions']) ? raw['expressions'] : {},
    joints: Array.isArray(raw['joints']) ? raw['joints'] : [],
    meta: {
      migratedFrom: 1,
      migratedAt: new Date().toISOString(),
    },
  };
}

function migrateSystemV2ToV3(raw: Record<string, unknown>): Record<string, unknown> {
  const idRaw = typeof raw['id'] === 'string' && raw['id'].trim() ? raw['id'].trim() : 'unknown_system';
  const existingRef =
    typeof raw['allowanceSetRef'] === 'string' && raw['allowanceSetRef'].trim()
      ? raw['allowanceSetRef'].trim()
      : `systems/${idRaw}/allowances.yaml`;

  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k !== 'allowances') {
      rest[k] = v;
    }
  }

  return {
    ...rest,
    schemaVersion: CONFIGURATOR_SYSTEM_SCHEMA_VERSION,
    family: mapLegacyFamilyId(raw['family']),
    variant: typeof raw['variant'] === 'string' ? raw['variant'] : null,
    allowanceSetRef: existingRef,
    meta: {
      migratedFrom: 2,
      migratedAt: new Date().toISOString(),
    },
  };
}

function migrateWindowConfigV1ToV2(raw: Record<string, unknown>): Record<string, unknown> {
  const systemId =
    typeof raw['systemId'] === 'string' && raw['systemId'].trim()
      ? raw['systemId'].trim()
      : typeof raw['systemCode'] === 'string' && raw['systemCode'].trim()
        ? raw['systemCode'].trim()
        : '';
  const widthVal =
    typeof raw['width_mm'] === 'number' || typeof raw['width_mm'] === 'string'
      ? raw['width_mm']
      : typeof raw['widthMm'] === 'number' || typeof raw['widthMm'] === 'string'
        ? raw['widthMm']
        : 1000;
  const heightVal =
    typeof raw['height_mm'] === 'number' || typeof raw['height_mm'] === 'string'
      ? raw['height_mm']
      : typeof raw['heightMm'] === 'number' || typeof raw['heightMm'] === 'string'
        ? raw['heightMm']
        : 1200;
  const glassThickness =
    typeof raw['glassThickness_mm'] === 'number' &&
    Number.isFinite(raw['glassThickness_mm']) &&
    raw['glassThickness_mm'] > 0
      ? raw['glassThickness_mm']
      : typeof raw['glassThicknessMm'] === 'number' &&
          Number.isFinite(raw['glassThicknessMm']) &&
          raw['glassThicknessMm'] > 0
        ? raw['glassThicknessMm']
        : 24;
  const transomCount =
    typeof raw['transomCount'] === 'number' &&
    Number.isInteger(raw['transomCount']) &&
    raw['transomCount'] > 0
      ? raw['transomCount']
      : 0;

  const grid =
    transomCount > 0
      ? {
          kind: 'split',
          orientation: 'horizontal',
          ratioExpr: '0.5',
          positionMmExpr: null,
          children: [
            { kind: 'cell', id: 'cell-top', fillingKind: 'fixed', openingKind: 'none' },
            { kind: 'cell', id: 'cell-bottom', fillingKind: 'fixed', openingKind: 'none' },
          ],
        }
      : {
          kind: 'cell',
          id: 'cell-main',
          fillingKind: 'fixed',
          openingKind: 'none',
        };

  return {
    schemaVersion: CONFIGURATOR_WINDOW_SCHEMA_VERSION,
    id: typeof raw['id'] === 'string' && raw['id'].trim() ? raw['id'].trim() : 'win-migrated-v1',
    systemId,
    windowType: typeof raw['windowType'] === 'string' ? raw['windowType'] : 'fixed',
    width_mm: widthVal,
    height_mm: heightVal,
    glassThickness_mm: glassThickness,
    parameters: isPlainRecord(raw['parameters']) ? raw['parameters'] : {},
    grid,
    meta: {
      migratedFrom: 1,
      migratedAt: new Date().toISOString(),
    },
  };
}

export function migrateSystemDefinitionToLatest(
  rawInput: unknown,
): ConfiguratorMigrationResult<SystemDefinition> {
  if (!isPlainRecord(rawInput)) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_SCHEMA_INVALID',
          '/root',
          'Definice systému musí být objekt.',
          'System definition must be an object.',
          'Zkontroluj kořenovou strukturu YAML/JSON souboru systému.',
        ),
      ],
    };
  }

  const ver = rawInput['schemaVersion'];
  if (
    typeof ver !== 'number' ||
    !Number.isInteger(ver) ||
    ver < 1 ||
    ver > CONFIGURATOR_SYSTEM_SCHEMA_VERSION
  ) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_MIGRATION_FAILED',
          '/schemaVersion',
          `Nepodporovaná verze schématu SystemDefinition: ${String(ver)}. Podporováno: 1..${CONFIGURATOR_SYSTEM_SCHEMA_VERSION}.`,
          `Unsupported SystemDefinition schemaVersion: ${String(ver)}. Supported: 1..${CONFIGURATOR_SYSTEM_SCHEMA_VERSION}.`,
          `Nastav schemaVersion na ${CONFIGURATOR_SYSTEM_SCHEMA_VERSION} (nebo 1–2 pro migraci).`,
        ),
      ],
    };
  }

  const steps: ConfiguratorMigrationStep[] = [];
  let candidate: Record<string, unknown> = { ...rawInput };
  if (ver === 1) {
    candidate = migrateSystemV1ToV3(rawInput);
    steps.push({
      fromVersion: 1,
      toVersion: CONFIGURATOR_SYSTEM_SCHEMA_VERSION,
      description: 'Migrace SystemDefinition v1 → v3 (rodiny, varianty, allowanceSetRef).',
    });
  } else if (ver === 2) {
    candidate = migrateSystemV2ToV3(rawInput);
    steps.push({
      fromVersion: 2,
      toVersion: CONFIGURATOR_SYSTEM_SCHEMA_VERSION,
      description: 'Migrace SystemDefinition v2 → v3 (multimodální rodiny, variant, allowanceSetRef).',
    });
  }

  const parsed = systemDefinitionSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((iss) =>
        makeIssue(
          'E_SCHEMA_INVALID',
          iss.path.length > 0 ? `/${iss.path.map((p) => String(p)).join('/')}` : '/root',
          iss.message,
          iss.message,
          'Oprav pole podle schemas/configurator/system_definition.schema.json.',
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

export function migrateWindowConfigToLatest(
  rawInput: unknown,
): ConfiguratorMigrationResult<WindowConfig> {
  if (!isPlainRecord(rawInput)) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_SCHEMA_INVALID',
          '/root',
          'Konfigurace okna musí být objekt.',
          'WindowConfig must be an object.',
          'Zadej platný JSON/YAML objekt konfigurace okna.',
        ),
      ],
    };
  }

  const ver = rawInput['schemaVersion'];
  if (
    typeof ver !== 'number' ||
    !Number.isInteger(ver) ||
    ver < 1 ||
    ver > CONFIGURATOR_WINDOW_SCHEMA_VERSION
  ) {
    return {
      ok: false,
      issues: [
        makeIssue(
          'E_MIGRATION_FAILED',
          '/schemaVersion',
          `Nepodporovaná verze schématu WindowConfig: ${String(ver)}. Podporováno: 1..${CONFIGURATOR_WINDOW_SCHEMA_VERSION}.`,
          `Unsupported WindowConfig schemaVersion: ${String(ver)}. Supported: 1..${CONFIGURATOR_WINDOW_SCHEMA_VERSION}.`,
          `Nastav schemaVersion na ${CONFIGURATOR_WINDOW_SCHEMA_VERSION}.`,
        ),
      ],
    };
  }

  const steps: ConfiguratorMigrationStep[] = [];
  let candidate: Record<string, unknown> = { ...rawInput };
  if (ver === 1) {
    candidate = migrateWindowConfigV1ToV2(rawInput);
    steps.push({
      fromVersion: 1,
      toVersion: CONFIGURATOR_WINDOW_SCHEMA_VERSION,
      description: 'Migrace WindowConfig v1 → v2 (stromové dělení grid, parametry, výrazy).',
    });
  }

  const parsed = windowConfigSchema.safeParse(candidate);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((iss) =>
        makeIssue(
          'E_SCHEMA_INVALID',
          iss.path.length > 0 ? `/${iss.path.map((p) => String(p)).join('/')}` : '/root',
          iss.message,
          iss.message,
          'Oprav pole podle schemas/configurator/window_config.schema.json.',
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
