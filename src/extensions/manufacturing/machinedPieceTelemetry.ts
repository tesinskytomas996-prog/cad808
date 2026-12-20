/**
 * Modul pro automatickou registraci výrobní telemetrie a hodnot z optického
 * kontrolního systému ke každému obrobenému kusu profilu (sériová sledovatelnost,
 * vyhodnocení kvality PASS / REWORK / SCRAP a statistiky dávky).
 */

export interface MachiningTelemetrySummary {
  readonly machineId: string;
  readonly operatorId?: string;
  readonly cycleTimeSec: number;
  readonly avgSpindleLoadPct: number;
  readonly maxSpindleLoadPct: number;
  readonly maxVibrationRmsG: number;
  readonly workpieceTempC: number;
  readonly thermalCompensationMm: number;
  readonly toolWearCompensationMm: number;
  readonly feedHoldEventsCount: number;
}

export interface OpticalInspectionResult {
  readonly cameraStationId: string;
  readonly measuredLengthMm: number;
  readonly nominalLengthMm: number;
  readonly lengthToleranceMm: number;
  readonly measuredStartAngleDeg: number;
  readonly nominalStartAngleDeg: number;
  readonly measuredEndAngleDeg: number;
  readonly nominalEndAngleDeg: number;
  readonly angleToleranceDeg: number;
  readonly surfaceDefectCount: number;
  readonly coatingScratchDetected?: boolean;
}

export type PieceQualityVerdict = 'pass' | 'rework' | 'scrap';

export interface MachinedPieceRecord {
  readonly serialId: string;
  readonly workOrderId: string;
  readonly componentId: string;
  readonly profileCode: string;
  readonly recordedAtIso: string;
  readonly telemetry: MachiningTelemetrySummary;
  readonly inspection: OpticalInspectionResult;
  readonly lengthDeviationMm: number;
  readonly startAngleDeviationDeg: number;
  readonly endAngleDeviationDeg: number;
  readonly verdict: PieceQualityVerdict;
  readonly findings_cs: readonly string[];
}

export interface TelemetryBatchStats {
  readonly totalPieces: number;
  readonly passCount: number;
  readonly reworkCount: number;
  readonly scrapCount: number;
  readonly firstPassYieldPct: number;
  readonly avgCycleTimeSec: number;
  readonly meanLengthDeviationMm: number;
  readonly maxAbsLengthDeviationMm: number;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function evaluatePieceRecord(
  telemetry: MachiningTelemetrySummary,
  inspection: OpticalInspectionResult,
): {
  readonly lengthDeviationMm: number;
  readonly startAngleDeviationDeg: number;
  readonly endAngleDeviationDeg: number;
  readonly verdict: PieceQualityVerdict;
  readonly findings_cs: string[];
} {
  const lengthDeviationMm = round3(inspection.measuredLengthMm - inspection.nominalLengthMm);
  const startAngleDeviationDeg = round3(
    inspection.measuredStartAngleDeg - inspection.nominalStartAngleDeg,
  );
  const endAngleDeviationDeg = round3(
    inspection.measuredEndAngleDeg - inspection.nominalEndAngleDeg,
  );

  const findings: string[] = [];
  let scrap = false;
  let rework = false;

  if (Math.abs(lengthDeviationMm) > inspection.lengthToleranceMm) {
    if (lengthDeviationMm < -inspection.lengthToleranceMm) {
      // Příliš krátký kus už nelze prodloužit -> zmetek
      scrap = true;
      findings.push(
        `Délka pod spodní tolerancí (${lengthDeviationMm.toFixed(2)} mm vs ±${inspection.lengthToleranceMm} mm) — nelze opravit.`,
      );
    } else {
      // Delší kus lze zkrátit / přeříznout
      rework = true;
      findings.push(
        `Délka nad horní tolerancí (+${lengthDeviationMm.toFixed(2)} mm vs ±${inspection.lengthToleranceMm} mm) — nutné přefrézování/zkrácení.`,
      );
    }
  }

  if (Math.abs(startAngleDeviationDeg) > inspection.angleToleranceDeg) {
    rework = true;
    findings.push(
      `Odchylka počátečního úhlu pokosu (${startAngleDeviationDeg.toFixed(2)}° vs ±${inspection.angleToleranceDeg}°).`,
    );
  }
  if (Math.abs(endAngleDeviationDeg) > inspection.angleToleranceDeg) {
    rework = true;
    findings.push(
      `Odchylka koncového úhlu pokosu (${endAngleDeviationDeg.toFixed(2)}° vs ±${inspection.angleToleranceDeg}°).`,
    );
  }

  if (inspection.surfaceDefectCount > 0 || inspection.coatingScratchDetected) {
    rework = true;
    findings.push(
      `Optická kontrola zaznamenala povrchové vady (${inspection.surfaceDefectCount})${inspection.coatingScratchDetected ? ' a škrábanec na laku' : ''}.`,
    );
  }

  if (telemetry.feedHoldEventsCount > 0) {
    findings.push(
      `Během obrábění došlo k ${telemetry.feedHoldEventsCount} nouzovému zastavení posuvu (feed-hold).`,
    );
  }

  const verdict: PieceQualityVerdict = scrap ? 'scrap' : rework ? 'rework' : 'pass';
  return {
    lengthDeviationMm,
    startAngleDeviationDeg,
    endAngleDeviationDeg,
    verdict,
    findings_cs: findings,
  };
}

/**
 * Registr pro ukládání výrobní telemetrie a optické kontroly ke každému obrobenému kusu.
 */
export class MachinedPieceTelemetryRegistry {
  private readonly records = new Map<string, MachinedPieceRecord>();

  registerPiece(input: {
    readonly serialId: string;
    readonly workOrderId: string;
    readonly componentId: string;
    readonly profileCode: string;
    readonly telemetry: MachiningTelemetrySummary;
    readonly inspection: OpticalInspectionResult;
  }): MachinedPieceRecord {
    const evalRes = evaluatePieceRecord(input.telemetry, input.inspection);
    const record: MachinedPieceRecord = {
      serialId: input.serialId,
      workOrderId: input.workOrderId,
      componentId: input.componentId,
      profileCode: input.profileCode,
      recordedAtIso: new Date().toISOString(),
      telemetry: input.telemetry,
      inspection: input.inspection,
      ...evalRes,
    };
    this.records.set(record.serialId, record);
    return record;
  }

  getBySerialId(serialId: string): MachinedPieceRecord | undefined {
    return this.records.get(serialId);
  }

  getByWorkOrder(workOrderId: string): readonly MachinedPieceRecord[] {
    return [...this.records.values()].filter((r) => r.workOrderId === workOrderId);
  }

  getBatchStats(workOrderId?: string): TelemetryBatchStats {
    const items = workOrderId
      ? this.getByWorkOrder(workOrderId)
      : [...this.records.values()];
    if (items.length === 0) {
      return {
        totalPieces: 0,
        passCount: 0,
        reworkCount: 0,
        scrapCount: 0,
        firstPassYieldPct: 0,
        avgCycleTimeSec: 0,
        meanLengthDeviationMm: 0,
        maxAbsLengthDeviationMm: 0,
      };
    }

    let passCount = 0;
    let reworkCount = 0;
    let scrapCount = 0;
    let sumCycle = 0;
    let sumDev = 0;
    let maxAbsDev = 0;

    for (const r of items) {
      if (r.verdict === 'pass') passCount += 1;
      else if (r.verdict === 'rework') reworkCount += 1;
      else scrapCount += 1;
      sumCycle += r.telemetry.cycleTimeSec;
      sumDev += r.lengthDeviationMm;
      if (Math.abs(r.lengthDeviationMm) > maxAbsDev) maxAbsDev = Math.abs(r.lengthDeviationMm);
    }

    return {
      totalPieces: items.length,
      passCount,
      reworkCount,
      scrapCount,
      firstPassYieldPct: Math.round((passCount / items.length) * 10000) / 100,
      avgCycleTimeSec: round3(sumCycle / items.length),
      meanLengthDeviationMm: round3(sumDev / items.length),
      maxAbsLengthDeviationMm: round3(maxAbsDev),
    };
  }

  exportAuditJson(): string {
    return JSON.stringify([...this.records.values()], null, 2);
  }

  clear(): void {
    this.records.clear();
  }
}
