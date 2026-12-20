/**
 * Čistý modul pro zpracování a filtraci terénních laserových měření (Laser Survey Data Integration)
 * uvnitř `src/extensions/assembly` bez narušení architektonických hranic.
 */

export interface LaserSurveyRawRecord {
  readonly pointId: string;
  readonly measuredDeltaXmm: number;
  readonly measuredDeltaYmm: number;
  readonly measuredDeltaZmm: number;
  readonly surfaceRoughnessMm?: number;
}

export interface LaserSurveyImportInput {
  readonly surveyBatchId: string;
  readonly rawRecords: readonly LaserSurveyRawRecord[];
  /** Filtr šumu: naměřené odchylky menší než tento prahový limit jsou považovány za šum [mm]. */
  readonly noiseFilterThresholdMm?: number;
  /** Maximální povolená geometrická odchylka [mm] před vyhlášením kolize/nevyhovujícího stavu. */
  readonly maxAllowableDeviationMm?: number;
}

export interface FilteredSurveyCorrection {
  readonly pointId: string;
  readonly filteredDeltaXmm: number;
  readonly filteredDeltaYmm: number;
  readonly filteredDeltaZmm: number;
  readonly noiseFilteredOut: boolean;
  readonly withinTolerance: boolean;
}

export interface LaserSurveyAuditResult {
  readonly surveyBatchId: string;
  readonly totalRecordsCount: number;
  readonly noiseFilteredCount: number;
  readonly maxObservedDeviationMm: number;
  readonly corrections: readonly FilteredSurveyCorrection[];
  readonly auditPassed: boolean;
  readonly suggestedWidthDeltaMm: number;
  readonly suggestedHeightDeltaMm: number;
  readonly diagnostics_cs: string;
}

export interface LaserSurveyDagSyncResult {
  readonly auditResult: LaserSurveyAuditResult;
  readonly updatedWidthMm: number;
  readonly updatedHeightMm: number;
  readonly bomAudited: boolean;
  readonly revisionHash: string;
}

/**
 * Filtruje šum z terénního měření, ověřuje tolerance a spočítá celkové korekce
 * pro rozměry sestavy (šířka / výška).
 */
export function processAndFilterLaserSurvey(
  input: LaserSurveyImportInput,
): LaserSurveyAuditResult {
  const noiseThreshold = input.noiseFilterThresholdMm ?? 0.35;
  const maxLimit = input.maxAllowableDeviationMm ?? 15.0;

  let noiseFilteredCount = 0;
  let maxObservedDeviationMm = 0;
  let sumDeltaX = 0;
  let sumDeltaY = 0;
  let recordCount = 0;

  const corrections: FilteredSurveyCorrection[] = input.rawRecords.map((rec) => {
    const rawMag = Math.hypot(rec.measuredDeltaXmm, rec.measuredDeltaYmm, rec.measuredDeltaZmm);
    if (rawMag > maxObservedDeviationMm) {
      maxObservedDeviationMm = rawMag;
    }

    const noiseFilteredOut = rawMag < noiseThreshold;
    if (noiseFilteredOut) {
      noiseFilteredCount += 1;
    }

    const fx = noiseFilteredOut ? 0 : Math.round(rec.measuredDeltaXmm * 1000) / 1000;
    const fy = noiseFilteredOut ? 0 : Math.round(rec.measuredDeltaYmm * 1000) / 1000;
    const fz = noiseFilteredOut ? 0 : Math.round(rec.measuredDeltaZmm * 1000) / 1000;

    if (!noiseFilteredOut) {
      sumDeltaX += fx;
      sumDeltaY += fy;
      recordCount += 1;
    }

    const withinTolerance = rawMag <= maxLimit;

    return {
      pointId: rec.pointId,
      filteredDeltaXmm: fx,
      filteredDeltaYmm: fy,
      filteredDeltaZmm: fz,
      noiseFilteredOut,
      withinTolerance,
    };
  });

  const avgDeltaX = recordCount > 0 ? sumDeltaX / recordCount : 0;
  const avgDeltaY = recordCount > 0 ? sumDeltaY / recordCount : 0;
  const suggestedWidthDeltaMm = Math.round(avgDeltaX * 2 * 100) / 100;
  const suggestedHeightDeltaMm = Math.round(avgDeltaY * 2 * 100) / 100;

  const allWithinTolerance = corrections.every((c) => c.withinTolerance);
  const auditPassed = allWithinTolerance && maxObservedDeviationMm <= maxLimit;

  return {
    surveyBatchId: input.surveyBatchId,
    totalRecordsCount: input.rawRecords.length,
    noiseFilteredCount,
    maxObservedDeviationMm: Math.round(maxObservedDeviationMm * 1000) / 1000,
    corrections,
    auditPassed,
    suggestedWidthDeltaMm,
    suggestedHeightDeltaMm,
    diagnostics_cs: `Laser survey "${input.surveyBatchId}": zpracováno ${input.rawRecords.length} bodů, odfiltrováno šumu: ${noiseFilteredCount}, max. odchylka=${maxObservedDeviationMm.toFixed(2)} mm [${auditPassed ? 'AUDIT ÚSPĚŠNÝ' : 'PŘEKROČENA TOLERANCE'}].`,
  };
}
