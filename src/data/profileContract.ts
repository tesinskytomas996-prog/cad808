import { z } from 'zod';
import { formatZodIssues, type ValidationIssue } from './errors';
import {
  ALUMINUM_DENSITY_G_PER_CM3,
  crossSectionSchema,
  PLAUSIBLE_AREA_MAX_MM2,
  PLAUSIBLE_AREA_MIN_MM2,
  point2DSchema,
  profileRecordSchema,
  type ProfileRecord,
} from './cortizo/schema';

/**
 * Modul `src/data/profileContract.ts`:
 * - vstupní Zod schémata pro entity, rozměry, materiály a metadata,
 * - typy odvozené výhradně přes `z.infer`,
 * - křížové validace nad rámec typů pomocí `.refine()` a `.superRefine()` s českými hláškami a cestou k poli,
 * - jednoduchý verzovaný migrační mechanismus v1 → v2,
 * - výstupní kontrakt `ProfileGeometry` pro další vrstvy (`src/kernel`, `src/extensions`, `src/app`).
 */

export const PROFILE_CONTRACT_VERSION = 2 as const;

const EPS = 1e-6;

function pointDistanceMm(a: readonly [number, number], b: readonly [number, number]): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

// ============================================================================
// 1. ENTITY (2D geometrické entity průřezu)
// ============================================================================

export const lineEntity2DSchema = z
  .object({
    kind: z.literal('line'),
    start: point2DSchema,
    end: point2DSchema,
    layer: z.string().min(1, 'Název vrstvy entity nesmí být prázdný.').optional(),
  })
  .superRefine((entity, ctx) => {
    if (pointDistanceMm(entity.start, entity.end) <= EPS) {
      ctx.addIssue({
        code: 'custom',
        path: ['end'],
        message: 'Úsečka má nulovou délku (počáteční a koncový bod jsou totožné).',
      });
    }
  });

export const arcEntity2DSchema = z
  .object({
    kind: z.literal('arc'),
    start: point2DSchema,
    mid: point2DSchema,
    end: point2DSchema,
    layer: z.string().min(1, 'Název vrstvy entity nesmí být prázdný.').optional(),
  })
  .superRefine((entity, ctx) => {
    if (pointDistanceMm(entity.start, entity.mid) <= EPS) {
      ctx.addIssue({
        code: 'custom',
        path: ['mid'],
        message: 'Průběžný bod oblouku splývá s počátečním bodem.',
      });
      return;
    }
    if (pointDistanceMm(entity.mid, entity.end) <= EPS) {
      ctx.addIssue({
        code: 'custom',
        path: ['end'],
        message: 'Koncový bod oblouku splývá s průběžným bodem.',
      });
      return;
    }
    const [x1, y1] = entity.start;
    const [x2, y2] = entity.mid;
    const [x3, y3] = entity.end;
    const cross = (x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1);
    if (Math.abs(cross) <= 1e-7) {
      ctx.addIssue({
        code: 'custom',
        path: ['mid'],
        message: 'Body oblouku leží na přímce (kolineární body netvoří kruhový oblouk).',
      });
    }
  });

export const circleEntity2DSchema = z.object({
  kind: z.literal('circle'),
  center: point2DSchema,
  radiusMm: z
    .number('Poloměr kružnice musí být číslo.')
    .finite('Poloměr kružnice musí být konečné číslo.')
    .positive('Poloměr kružnice musí být kladný.'),
  isHole: z.boolean().default(false),
  layer: z.string().min(1, 'Název vrstvy entity nesmí být prázdný.').optional(),
});

export const polylineEntity2DSchema = z
  .object({
    kind: z.literal('polyline'),
    vertices: z
      .array(point2DSchema)
      .min(2, 'Lomená čára musí obsahovat alespoň 2 vrcholy.'),
    closed: z.boolean().default(true),
    isHole: z.boolean().default(false),
    layer: z.string().min(1, 'Název vrstvy entity nesmí být prázdný.').optional(),
  })
  .superRefine((poly, ctx) => {
    if (poly.closed && poly.vertices.length < 3) {
      ctx.addIssue({
        code: 'custom',
        path: ['vertices'],
        message: 'Uzavřená lomená čára musí mít alespoň 3 vrcholy.',
      });
    }
    for (let i = 1; i < poly.vertices.length; i += 1) {
      if (pointDistanceMm(poly.vertices[i - 1]!, poly.vertices[i]!) <= EPS) {
        ctx.addIssue({
          code: 'custom',
          path: ['vertices', i],
          message: `Vrchol ${i} splývá s předchozím vrcholem (nulový segment).`,
        });
      }
    }
  });

export const profileEntitySchema = z.discriminatedUnion('kind', [
  lineEntity2DSchema,
  arcEntity2DSchema,
  circleEntity2DSchema,
  polylineEntity2DSchema,
]);

// ============================================================================
// 2. ROZMĚRY
// ============================================================================

export const profileDimensionsSchema = z
  .object({
    weightGPerM: z
      .number('Hmotnost musí být číslo.')
      .finite('Hmotnost musí být konečné číslo.')
      .positive('Hmotnost (g/m) musí být kladná.'),
    surfaceDm2PerM: z
      .number('Povrch musí být číslo.')
      .finite('Povrch musí být konečné číslo.')
      .positive('Povrch (dm²/m) musí být kladný.'),
    depthMm: z
      .number('Stavební hloubka musí být číslo.')
      .finite('Stavební hloubka musí být konečné číslo.')
      .positive('Stavební hloubka (mm) musí být kladná.')
      .optional(),
    ptmMm: z
      .number('PTM musí být číslo.')
      .finite('PTM musí být konečné číslo.')
      .positive('Přerušený tepelný most PTM (mm) musí být kladný.')
      .optional(),
    outerWidthMm: z
      .number('Vnější šířka musí být číslo.')
      .finite('Vnější šířka musí být konečné číslo.')
      .positive('Vnější šířka (mm) musí být kladná.')
      .optional(),
    outerHeightMm: z
      .number('Vnější výška musí být číslo.')
      .finite('Vnější výška musí být konečné číslo.')
      .positive('Vnější výška (mm) musí být kladná.')
      .optional(),
    wallThicknessMm: z
      .number('Tloušťka stěny musí být číslo.')
      .finite('Tloušťka stěny musí být konečné číslo.')
      .positive('Tloušťka stěny (mm) musí být kladná.')
      .optional(),
    lengthMm: z
      .number('Délka musí být číslo.')
      .finite('Délka musí být konečné číslo.')
      .positive('Délka profilu (mm) musí být kladná.')
      .default(1000),
    derivedAreaMm2: z
      .number()
      .finite()
      .positive()
      .optional(),
  })
  .superRefine((dim, ctx) => {
    if (dim.ptmMm !== undefined && dim.depthMm !== undefined && dim.ptmMm > dim.depthMm) {
      ctx.addIssue({
        code: 'custom',
        path: ['ptmMm'],
        message: `Přerušený tepelný most PTM (${dim.ptmMm} mm) nesmí být větší než hloubka profilu (${dim.depthMm} mm).`,
      });
    }

    if (
      dim.wallThicknessMm !== undefined &&
      dim.outerWidthMm !== undefined &&
      dim.wallThicknessMm * 2 >= dim.outerWidthMm
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['wallThicknessMm'],
        message: `Dvojnásobek tloušťky stěny (${(dim.wallThicknessMm * 2).toFixed(2)} mm) musí být menší než vnější šířka (${dim.outerWidthMm} mm).`,
      });
    }

    if (
      dim.wallThicknessMm !== undefined &&
      dim.outerHeightMm !== undefined &&
      dim.wallThicknessMm * 2 >= dim.outerHeightMm
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['wallThicknessMm'],
        message: `Dvojnásobek tloušťky stěny (${(dim.wallThicknessMm * 2).toFixed(2)} mm) musí být menší než vnější výška (${dim.outerHeightMm} mm).`,
      });
    }
  });

// ============================================================================
// 3. MATERIÁLY
// ============================================================================

export const profileMaterialCategorySchema = z.enum([
  'aluminum',
  'steel',
  'brass',
  'polymer',
]);

export const materialSpecSchema = z
  .object({
    id: z.enum([
      'aluminum-brushed',
      'steel-anodized',
      'steel-machined',
      'brass',
      'polymer-slate',
    ]),
    category: profileMaterialCategorySchema.default('aluminum'),
    name: z.string().min(1, 'Název materiálu nesmí být prázdný.'),
    alloy: z.string().min(1, 'Označení slitiny nesmí být prázdné.').default('EN AW-6063 T5'),
    densityGPerCm3: z
      .number('Hustota materiálu musí být číslo.')
      .finite('Hustota materiálu musí být konečné číslo.')
      .positive('Hustota materiálu (g/cm³) musí být kladná.')
      .default(ALUMINUM_DENSITY_G_PER_CM3),
    elasticModulusGPa: z
      .number('Modul pružnosti musí být číslo.')
      .finite('Modul pružnosti musí být konečné číslo.')
      .positive('Modul pružnosti E (GPa) musí být kladný.')
      .default(69),
    yieldStrengthMPa: z
      .number('Mez kluzu musí být číslo.')
      .finite('Mez kluzu musí být konečné číslo.')
      .positive('Mez kluzu Rp0,2 (MPa) musí být kladná.')
      .default(110),
    finish: z.string().default('surový'),
  })
  .refine(
    (mat) => mat.category !== 'aluminum' || (mat.densityGPerCm3 >= 2.5 && mat.densityGPerCm3 <= 2.9),
    {
      path: ['densityGPerCm3'],
      message: 'Hustota hliníkové slitiny musí být v obvyklém rozsahu 2,5 až 2,9 g/cm³.',
    },
  );

// ============================================================================
// 4. METADATA
// ============================================================================

export const profileSourceKindSchema = z.enum([
  'csv',
  'dxf',
  'step',
  'iges',
  'pdf_vector',
  'manual',
]);

export const profileMetadataSchema = z
  .object({
    code: z.string().min(1, 'Kód profilu nesmí být prázdný.'),
    system: z.string().min(1, 'Systém profilu nesmí být prázdný.'),
    type: z.string().min(1, 'Typ profilu nesmí být prázdný.'),
    category: z.string().min(1, 'Kategorie profilu nesmí být prázdná.'),
    descriptionCs: z.string().min(1, 'Český popis profilu nesmí být prázdný.'),
    descriptionEs: z.string().default(''),
    note: z.string().default(''),
    source: profileSourceKindSchema.default('csv'),
    approximate: z.boolean().default(true),
    createdAtIso: z
      .string()
      .refine((val) => !Number.isNaN(Date.parse(val)), {
        message: 'Pole createdAtIso musí být platné ISO datum.',
      })
      .optional(),
  })
  .superRefine((meta, ctx) => {
    if (/\s{2,}/.test(meta.code)) {
      ctx.addIssue({
        code: 'custom',
        path: ['code'],
        message: 'Kód profilu nesmí obsahovat vícenásobné mezery.',
      });
    }
  });

// ============================================================================
// 5. VSTUPNÍ SCHÉMATA (v1 & v2) + KŘÍŽOVÁ VALIDACE
// ============================================================================

export const profileInputV1Schema = profileRecordSchema;

export const profileInputV2Schema = z
  .object({
    schemaVersion: z.literal(PROFILE_CONTRACT_VERSION),
    metadata: profileMetadataSchema,
    material: materialSpecSchema,
    dimensions: profileDimensionsSchema,
    entities: z.array(profileEntitySchema).default([]),
    crossSection: crossSectionSchema.optional(),
  })
  .superRefine((input, ctx) => {
    const derivedArea = input.dimensions.weightGPerM / input.material.densityGPerCm3;
    if (derivedArea < PLAUSIBLE_AREA_MIN_MM2 || derivedArea > PLAUSIBLE_AREA_MAX_MM2) {
      ctx.addIssue({
        code: 'custom',
        path: ['dimensions', 'weightGPerM'],
        message: `Odvozená plocha průřezu ${derivedArea.toFixed(1)} mm² (hmotnost / ${input.material.densityGPerCm3}) je mimo obvyklý rozsah [${PLAUSIBLE_AREA_MIN_MM2}, ${PLAUSIBLE_AREA_MAX_MM2}] mm².`,
      });
    }

    if (input.crossSection?.source === 'contour' && input.metadata.approximate) {
      ctx.addIssue({
        code: 'custom',
        path: ['metadata', 'approximate'],
        message: 'Přesný konturový průřez (source = "contour") nesmí mít nastaven příznak approximate = true.',
      });
    }

    if (!input.crossSection && input.entities.length === 0 && !input.metadata.approximate) {
      ctx.addIssue({
        code: 'custom',
        path: ['metadata', 'approximate'],
        message: 'Profil bez přesné 2D kontury i bez entit musí být označen jako approximate = true.',
      });
    }
  });

// ============================================================================
// 6. VÝSTUPNÍ KONTRAKT: ProfileGeometry (všechny typy odvozené přes z.infer)
// ============================================================================

export const profileGeometrySchema = z
  .object({
    schemaVersion: z.literal(PROFILE_CONTRACT_VERSION),
    metadata: profileMetadataSchema,
    material: materialSpecSchema,
    dimensions: profileDimensionsSchema.safeExtend({
      derivedAreaMm2: z.number().finite().positive('Odvozená plocha musí být kladná.'),
    }),
    entities: z.array(profileEntitySchema),
    crossSection: crossSectionSchema.optional(),
    approximate: z.boolean(),
    provenance: z.object({
      originalVersion: z.number().int().positive(),
      migrated: z.boolean(),
      validatedAtIso: z.string(),
    }),
  })
  .superRefine((geom, ctx) => {
    const expectedArea = geom.dimensions.weightGPerM / geom.material.densityGPerCm3;
    const relDiff = Math.abs(geom.dimensions.derivedAreaMm2 - expectedArea) / Math.max(1e-9, expectedArea);
    if (relDiff > 0.05) {
      ctx.addIssue({
        code: 'custom',
        path: ['dimensions', 'derivedAreaMm2'],
        message: `Odvozená plocha (${geom.dimensions.derivedAreaMm2.toFixed(1)} mm²) se liší od hmotnostního poměru (${expectedArea.toFixed(1)} mm²) o více než 5 %.`,
      });
    }
  });

export type LineEntity2D = z.infer<typeof lineEntity2DSchema>;
export type ArcEntity2D = z.infer<typeof arcEntity2DSchema>;
export type CircleEntity2D = z.infer<typeof circleEntity2DSchema>;
export type PolylineEntity2D = z.infer<typeof polylineEntity2DSchema>;
export type ProfileEntity = z.infer<typeof profileEntitySchema>;
export type ProfileDimensions = z.infer<typeof profileDimensionsSchema>;
export type ProfileMaterialCategory = z.infer<typeof profileMaterialCategorySchema>;
export type MaterialSpec = z.infer<typeof materialSpecSchema>;
export type ProfileSourceKind = z.infer<typeof profileSourceKindSchema>;
export type ProfileMetadata = z.infer<typeof profileMetadataSchema>;
export type ProfileInputV1 = z.infer<typeof profileInputV1Schema>;
export type ProfileInputV2 = z.infer<typeof profileInputV2Schema>;
export type ProfileGeometry = z.infer<typeof profileGeometrySchema>;

// ============================================================================
// 7. JEDNODUCHÝ MIGRAČNÍ MECHANISMUS MEZI VERZEMI (v1 → v2)
// ============================================================================

export interface ProfileMigrationStep {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly description: string;
}

export type ProfileMigrationOutcome =
  | {
      readonly ok: true;
      readonly data: ProfileInputV2;
      readonly originalVersion: number;
      readonly migrated: boolean;
      readonly steps: readonly ProfileMigrationStep[];
    }
  | {
      readonly ok: false;
      readonly errors: readonly ValidationIssue[];
    };

export const DEFAULT_ALUMINUM_MATERIAL: MaterialSpec = {
  id: 'aluminum-brushed',
  category: 'aluminum',
  name: 'Hliník EN AW-6063 T5',
  alloy: 'EN AW-6063 T5',
  densityGPerCm3: ALUMINUM_DENSITY_G_PER_CM3,
  elasticModulusGPa: 69,
  yieldStrengthMPa: 110,
  finish: 'surový',
};

function migrateProfileV1RecordToV2(v1: ProfileRecord): ProfileInputV2 {
  const isContour = v1.crossSection?.source === 'contour';
  return {
    schemaVersion: PROFILE_CONTRACT_VERSION,
    metadata: {
      code: v1.code,
      system: v1.system,
      type: v1.type,
      category: v1.category,
      descriptionCs: v1.descriptionCs,
      descriptionEs: v1.descriptionEs,
      note: v1.note,
      source: isContour ? 'dxf' : 'csv',
      approximate: isContour ? false : (v1.approximate ?? true),
    },
    material: DEFAULT_ALUMINUM_MATERIAL,
    dimensions: {
      weightGPerM: v1.weightGPerM,
      surfaceDm2PerM: v1.surfaceDm2PerM,
      depthMm: v1.depthMm,
      ptmMm: v1.ptmMm,
      lengthMm: 1000,
      derivedAreaMm2: v1.weightGPerM / ALUMINUM_DENSITY_G_PER_CM3,
    },
    entities: [],
    crossSection: v1.crossSection,
  };
}

/**
 * Migruje libovolný podporovaný vstup profilu (v1 plochý záznam Cortizo nebo v2 strukturovaný vstup)
 * na aktuální verzi schématu (v2). Chyby vracejí cestu k poli i české hlášení.
 */
export function migrateProfileInputToLatest(rawInput: unknown): ProfileMigrationOutcome {
  if (typeof rawInput !== 'object' || rawInput === null || Array.isArray(rawInput)) {
    return {
      ok: false,
      errors: [
        {
          path: 'root',
          code: 'invalid_type',
          message: 'Vstup profilu musí být objekt JSON.',
        },
      ],
    };
  }

  const record = rawInput as Record<string, unknown>;
  const rawVersion = record['schemaVersion'];

  if (rawVersion === undefined) {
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

  if (typeof rawVersion !== 'number' || !Number.isInteger(rawVersion)) {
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

  if (rawVersion < 1) {
    return {
      ok: false,
      errors: [
        {
          path: 'schemaVersion',
          code: 'custom',
          message: `Nepodporovaná verze profilu (v${rawVersion}). Minimální podporovaná verze je v1.`,
        },
      ],
    };
  }

  if (rawVersion > PROFILE_CONTRACT_VERSION) {
    return {
      ok: false,
      errors: [
        {
          path: 'schemaVersion',
          code: 'custom',
          message: `Nepodporovaná novější verze profilu (v${rawVersion}). Nejvyšší podporovaná verze je v${PROFILE_CONTRACT_VERSION}.`,
        },
      ],
    };
  }

  if (rawVersion === 1) {
    const parsedV1 = profileInputV1Schema.safeParse(rawInput);
    if (!parsedV1.success) {
      return {
        ok: false,
        errors: formatZodIssues(parsedV1.error),
      };
    }

    const migratedV2 = migrateProfileV1RecordToV2(parsedV1.data);
    const validatedV2 = profileInputV2Schema.safeParse(migratedV2);
    if (!validatedV2.success) {
      return {
        ok: false,
        errors: formatZodIssues(validatedV2.error),
      };
    }

    return {
      ok: true,
      data: validatedV2.data,
      originalVersion: 1,
      migrated: true,
      steps: [
        {
          fromVersion: 1,
          toVersion: 2,
          description: 'Migrace profilu v1 → v2 (rozdělení na metadata, materiál, rozměry a entity).',
        },
      ],
    };
  }

  const parsedV2 = profileInputV2Schema.safeParse(rawInput);
  if (!parsedV2.success) {
    return {
      ok: false,
      errors: formatZodIssues(parsedV2.error),
    };
  }

  return {
    ok: true,
    data: parsedV2.data,
    originalVersion: 2,
    migrated: false,
    steps: [],
  };
}

export type LoadProfileGeometryResult =
  | {
      readonly ok: true;
      readonly data: ProfileGeometry;
      readonly originalVersion: number;
      readonly migrated: boolean;
      readonly migrationSteps: readonly ProfileMigrationStep[];
    }
  | {
      readonly ok: false;
      readonly errors: readonly ValidationIssue[];
    };

/**
 * Validuje a (v případě starší verze v1) zmigruje vstupní data profilu na výstupní kontrakt `ProfileGeometry`.
 */
export function loadProfileGeometry(rawInput: unknown): LoadProfileGeometryResult {
  const migrated = migrateProfileInputToLatest(rawInput);
  if (!migrated.ok) {
    return migrated;
  }

  const v2 = migrated.data;
  const derivedAreaMm2 =
    v2.dimensions.derivedAreaMm2 ?? v2.dimensions.weightGPerM / v2.material.densityGPerCm3;

  const candidate: ProfileGeometry = {
    schemaVersion: PROFILE_CONTRACT_VERSION,
    metadata: v2.metadata,
    material: v2.material,
    dimensions: {
      ...v2.dimensions,
      derivedAreaMm2,
    },
    entities: v2.entities,
    crossSection: v2.crossSection,
    approximate: v2.metadata.approximate,
    provenance: {
      originalVersion: migrated.originalVersion,
      migrated: migrated.migrated,
      validatedAtIso: new Date().toISOString(),
    },
  };

  const validated = profileGeometrySchema.safeParse(candidate);
  if (!validated.success) {
    return {
      ok: false,
      errors: formatZodIssues(validated.error),
    };
  }

  return {
    ok: true,
    data: validated.data,
    originalVersion: migrated.originalVersion,
    migrated: migrated.migrated,
    migrationSteps: migrated.steps,
  };
}

/**
 * Převede validní Cortizo `ProfileRecord` (v1) přímo na výstupní kontrakt `ProfileGeometry` (v2).
 */
export function toProfileGeometry(record: ProfileRecord): ProfileGeometry {
  const res = loadProfileGeometry(record);
  if (!res.ok) {
    throw new Error(res.errors.map((e) => `${e.path}: ${e.message}`).join('; '));
  }
  return res.data;
}
