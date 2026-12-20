import { z } from 'zod';

/**
 * Zod schémata pro katalog hliníkových profilů Cortizo (Krok 2 Cortizo).
 * Vrstva src/data nezná OpenCascade.js ani Three.js.
 * Hustota slitiny hliníku EN AW-6063: 2,7 g/cm³ = 0,0027 g/mm³ => plocha [mm²] = hmotnost [g/m] / 2,7.
 */

export const PROFILE_SCHEMA_VERSION = 1 as const;
export const ALUMINUM_DENSITY_G_PER_CM3 = 2.7;
export const PLAUSIBLE_AREA_MIN_MM2 = 15;
export const PLAUSIBLE_AREA_MAX_MM2 = 6000;

export const point2DSchema = z.tuple([z.number().finite(), z.number().finite()]);

export const lineSegment2DSchema = z.object({
  kind: z.literal('line'),
  start: point2DSchema,
  end: point2DSchema,
});

export const arcSegment2DSchema = z.object({
  kind: z.literal('arc'),
  start: point2DSchema,
  /** Průběžný bod na kruhovém oblouku (3-bodová definice pro jednoznačný přenos do OCCT). */
  mid: point2DSchema,
  end: point2DSchema,
});

export const contourSegment2DSchema = z.discriminatedUnion('kind', [
  lineSegment2DSchema,
  arcSegment2DSchema,
]);

export const closedLoop2DSchema = z
  .array(contourSegment2DSchema)
  .min(1, 'Uzavřená kontura musí obsahovat alespoň jeden segment');

export const crossSectionSchema = z.object({
  source: z.enum(['contour', 'pdf_vector', 'equivalent']),
  outerLoop: closedLoop2DSchema,
  holes: z.array(closedLoop2DSchema).default([]),
});

export const profileRecordSchema = z
  .object({
    schemaVersion: z.literal(PROFILE_SCHEMA_VERSION).default(PROFILE_SCHEMA_VERSION),
    code: z.string().min(1, 'Kód profilu nesmí být prázdný'),
    category: z.string().min(1, 'Kategorie nesmí být prázdná'),
    system: z.string().min(1, 'Systém nelze odvodit — prázdná hodnota'),
    type: z.string().min(1, 'Typ profilu nelze odvodit — prázdná hodnota'),
    descriptionCs: z.string().min(1, 'Český popis nesmí být prázdný'),
    descriptionEs: z.string().default(''),
    weightGPerM: z
      .number()
      .finite('Hmotnost musí být konečné číslo')
      .positive('Hmotnost (g/m) musí být kladná'),
    surfaceDm2PerM: z
      .number()
      .finite('Povrch musí být konečné číslo')
      .positive('Povrch (dm²/m) musí být kladný'),
    depthMm: z.number().finite().positive('Hloubka (mm) musí být kladná').optional(),
    ptmMm: z.number().finite().positive('PTM (mm) musí být kladné').optional(),
    note: z.string().default(''),
    /** Budoucí přesná 2D geometrie z DXF (zatím zůstává undefined pro CSV bez obrysů). */
    crossSection: crossSectionSchema.optional(),
    /** Volitelný příznak náhradního průřezu; po importu přesné DXF kontury se odstraňuje. */
    approximate: z.boolean().optional(),
  })
  .superRefine((record, ctx) => {
    const derivedAreaMm2 = record.weightGPerM / ALUMINUM_DENSITY_G_PER_CM3;
    if (derivedAreaMm2 < PLAUSIBLE_AREA_MIN_MM2 || derivedAreaMm2 > PLAUSIBLE_AREA_MAX_MM2) {
      ctx.addIssue({
        code: 'custom',
        path: ['weightGPerM'],
        message: `Odvozená plocha průřezu ${derivedAreaMm2.toFixed(1)} mm² (hmotnost / 2,7) je mimo obvyklý rozsah [${PLAUSIBLE_AREA_MIN_MM2}, ${PLAUSIBLE_AREA_MAX_MM2}] mm².`,
      });
    }
  });

export type Point2D = z.infer<typeof point2DSchema>;
export type ContourSegment2D = z.infer<typeof contourSegment2DSchema>;
export type ClosedLoop2D = z.infer<typeof closedLoop2DSchema>;
export type CrossSection = z.infer<typeof crossSectionSchema>;
export type ProfileRecord = z.infer<typeof profileRecordSchema>;

/**
 * Výstupní kontrakt pro budoucí DXF parser i pro OpenCascade.js kernel (Krok 3).
 * Kernel nikdy nečte CSV ani soubory; dostává výhradně tento kontrakt.
 */
export interface ProfileGeometryInput {
  readonly code: string;
  readonly system: string;
  readonly type: string;
  readonly weightGPerM: number;
  readonly surfaceDm2PerM: number;
  readonly depthMm?: number;
  readonly ptmMm?: number;
  readonly note: string;
  readonly crossSection?: CrossSection;
  readonly approximate?: boolean;
}

export function toProfileGeometryInput(record: ProfileRecord): ProfileGeometryInput {
  const input: ProfileGeometryInput = {
    code: record.code,
    system: record.system,
    type: record.type,
    weightGPerM: record.weightGPerM,
    surfaceDm2PerM: record.surfaceDm2PerM,
    depthMm: record.depthMm,
    ptmMm: record.ptmMm,
    note: record.note,
    crossSection: record.crossSection,
  };
  return record.approximate !== undefined ? { ...input, approximate: record.approximate } : input;
}
