import { z } from 'zod';
import { formatZodIssues, type ValidationIssue } from './errors';
import {
  materialIdSchema,
  parameterDefinitionSchema,
  SCHEMA_VERSION,
  vec3ExprSchema,
  vec3NumberSchema,
  scalarExprSchema,
} from './schema';

export interface MigrationStepReport {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly description: string;
}

export interface SchemaMigration {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly description: string;
  migrate(doc: Record<string, unknown>): MigrationTransformResult;
}

export type MigrationTransformResult =
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly errors: readonly ValidationIssue[] };

export type MigrationOutcome =
  | {
      readonly ok: true;
      readonly data: unknown;
      readonly originalVersion: number;
      readonly migrated: boolean;
      readonly steps: readonly MigrationStepReport[];
    }
  | {
      readonly ok: false;
      readonly errors: readonly ValidationIssue[];
    };

/**
 * Legacy schéma v1 (Krok 1): pouze primitiva box a cylinder, bez sphere/boolean a bez TopoRef.
 * Povolené mírnější výchozí hodnoty pro position/rotationDeg/material/step/unit se při migraci doplní.
 */
const legacyV1BaseFeatureSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  position: vec3ExprSchema.optional(),
  rotationDeg: vec3NumberSchema.optional(),
  material: materialIdSchema.optional(),
});

const legacyV1BoxFeatureSchema = legacyV1BaseFeatureSchema.extend({
  kind: z.literal('box'),
  width: scalarExprSchema,
  height: scalarExprSchema,
  depth: scalarExprSchema,
});

const legacyV1CylinderFeatureSchema = legacyV1BaseFeatureSchema.extend({
  kind: z.literal('cylinder'),
  radius: scalarExprSchema,
  height: scalarExprSchema,
  radialSegments: z.number().int().min(6).max(96).optional(),
});

const legacyV1ParameterSchema = z.object({
  label: z.string().min(1),
  value: z.number().finite(),
  min: z.number().finite(),
  max: z.number().finite(),
  step: z.number().finite().positive().optional(),
  unit: z.literal('mm').optional(),
});

export const legacyDocumentV1Schema = z.object({
  schemaVersion: z.literal(1),
  id: z.string().min(1),
  name: z.string().min(1),
  units: z.literal('mm'),
  parameters: z.record(z.string().min(1), legacyV1ParameterSchema),
  features: z
    .array(z.discriminatedUnion('kind', [legacyV1BoxFeatureSchema, legacyV1CylinderFeatureSchema]))
    .min(1, 'Dokument v1 musí obsahovat alespoň jeden prvek.'),
});

/**
 * Migrace v1 -> v2:
 * - aktualizuje schemaVersion z 1 na 2,
 * - doplní výchozí step a unit do parametrů,
 * - normalizuje position, rotationDeg, material a radialSegments na prvcích.
 */
export const migrateV1ToV2: SchemaMigration = {
  fromVersion: 1,
  toVersion: 2,
  description: 'Migrace schématu v1 → v2 (doplnění výchozích vlastností pro feature tree v2).',
  migrate(rawDoc: Record<string, unknown>): MigrationTransformResult {
    const parsed = legacyDocumentV1Schema.safeParse(rawDoc);
    if (!parsed.success) {
      return {
        ok: false,
        errors: formatZodIssues(parsed.error),
      };
    }

    const v1 = parsed.data;
    const normalizedParams: Record<string, z.infer<typeof parameterDefinitionSchema>> = {};
    for (const [key, param] of Object.entries(v1.parameters)) {
      normalizedParams[key] = {
        label: param.label,
        value: param.value,
        min: param.min,
        max: param.max,
        step: param.step ?? 1,
        unit: param.unit ?? 'mm',
      };
    }

    const normalizedFeatures = v1.features.map((feature) => {
      const common = {
        id: feature.id,
        name: feature.name,
        position: feature.position ?? ([0, 0, 0] as const),
        rotationDeg: feature.rotationDeg ?? ([0, 0, 0] as const),
        material: feature.material ?? ('aluminum-brushed' as const),
      };

      if (feature.kind === 'box') {
        return {
          ...common,
          kind: 'box' as const,
          width: feature.width,
          height: feature.height,
          depth: feature.depth,
        };
      }

      return {
        ...common,
        kind: 'cylinder' as const,
        radius: feature.radius,
        height: feature.height,
        radialSegments: feature.radialSegments ?? 36,
      };
    });

    return {
      ok: true,
      data: {
        schemaVersion: 2,
        id: v1.id,
        name: v1.name,
        units: v1.units,
        parameters: normalizedParams,
        features: normalizedFeatures,
      },
    };
  },
};

export const SCHEMA_MIGRATIONS: readonly SchemaMigration[] = [migrateV1ToV2];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Sekvenčně převede libovolný podporovaný JSON objekt na nejnovější verzi schématu (SCHEMA_VERSION).
 */
export function migrateDocumentToLatest(
  rawInput: unknown,
  migrations: readonly SchemaMigration[] = SCHEMA_MIGRATIONS,
): MigrationOutcome {
  if (!isPlainObject(rawInput)) {
    return {
      ok: false,
      errors: [
        {
          path: 'root',
          code: 'invalid_type',
          message: 'Vstupní dokument musí být JSON objekt.',
        },
      ],
    };
  }

  const versionValue = rawInput['schemaVersion'];
  if (versionValue === undefined) {
    return {
      ok: false,
      errors: [
        {
          path: 'schemaVersion',
          code: 'invalid_type',
          message: 'Chybí povinné pole "schemaVersion".',
        },
      ],
    };
  }

  if (typeof versionValue !== 'number' || !Number.isInteger(versionValue)) {
    return {
      ok: false,
      errors: [
        {
          path: 'schemaVersion',
          code: 'invalid_type',
          message: 'Pole "schemaVersion" musí být celé číslo.',
        },
      ],
    };
  }

  if (versionValue > SCHEMA_VERSION) {
    return {
      ok: false,
      errors: [
        {
          path: 'schemaVersion',
          code: 'custom',
          message: `Nepodporovaná novější verze schématu (v${versionValue}). Nejvyšší podporovaná verze je v${SCHEMA_VERSION}.`,
        },
      ],
    };
  }

  if (versionValue < 1) {
    return {
      ok: false,
      errors: [
        {
          path: 'schemaVersion',
          code: 'custom',
          message: `Nepodporovaná verze schématu (v${versionValue}). Minimální podporovaná verze je v1.`,
        },
      ],
    };
  }

  let currentVersion = versionValue;
  let currentData: Record<string, unknown> = rawInput;
  const appliedSteps: MigrationStepReport[] = [];
  const visitedVersions = new Set<number>([currentVersion]);

  while (currentVersion < SCHEMA_VERSION) {
    const migration = migrations.find((candidate) => candidate.fromVersion === currentVersion);
    if (!migration) {
      return {
        ok: false,
        errors: [
          {
            path: 'schemaVersion',
            code: 'custom',
            message: `Chybí migrace ze schématu v${currentVersion} na novější verzi.`,
          },
        ],
      };
    }
    if (migration.toVersion <= currentVersion || visitedVersions.has(migration.toVersion)) {
      return {
        ok: false,
        errors: [
          {
            path: 'schemaVersion',
            code: 'custom',
            message: `Detekován neplatný migrační krok (v${migration.fromVersion} → v${migration.toVersion}).`,
          },
        ],
      };
    }

    const stepResult = migration.migrate(currentData);
    if (!stepResult.ok) {
      return {
        ok: false,
        errors: stepResult.errors,
      };
    }

    appliedSteps.push({
      fromVersion: migration.fromVersion,
      toVersion: migration.toVersion,
      description: migration.description,
    });
    currentData = stepResult.data;
    currentVersion = migration.toVersion;
    visitedVersions.add(currentVersion);
  }

  return {
    ok: true,
    data: currentData,
    originalVersion: versionValue,
    migrated: appliedSteps.length > 0,
    steps: appliedSteps,
  };
}
