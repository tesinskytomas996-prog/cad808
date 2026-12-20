/**
 * Rozhraní pro definici spojovacích vazeb, automatické generování tolerancí
 * pro 5-osé NC obrábění a přímý překlad na čitelný 5-osý NC/G-kód pro
 * frézování miter (pokosových) spojů na hliníkových profilech.
 */

export type JointMillingKind = 'miter_45' | 'custom_miter' | 'tee_coped';
export type ToleranceClass = 'fine' | 'medium' | 'coarse';

export interface FiveAxisToleranceSpec {
  readonly toleranceClass: ToleranceClass;
  readonly lengthToleranceMm: number;
  readonly angleToleranceDeg: number;
  readonly flatnessToleranceMm: number;
  readonly coatingAllowanceMm: number;
  readonly recommendedFeedMmMin: number;
}

export interface JointConnectionBindingSpec {
  readonly jointId: string;
  readonly profileCode: string;
  readonly kind: JointMillingKind;
  readonly intersectionAngleDeg: number;
  readonly sectionWidthMm: number;
  readonly sectionHeightMm: number;
  readonly targetCutDepthMm: number;
  readonly nodePositionMm: readonly [number, number, number];
  /** Tloušťka práškového laku (µm -> převedeno na mm pro kompenzaci). */
  readonly coatingThicknessUm?: number;
  readonly toleranceClass?: ToleranceClass;
  readonly toolDiameterMm?: number;
  readonly spindleRpm?: number;
  readonly safeZMm?: number;
}

export interface GeneratedJointNcProgram {
  readonly jointId: string;
  readonly profileCode: string;
  readonly tolerances: FiveAxisToleranceSpec;
  readonly gcode: string;
  readonly lineCount: number;
  readonly compensatedCutOffsetMm: number;
  readonly formatNotice: string;
}

/**
 * Automaticky odvodí toleranční pásma pro 5-osé NC obrábění podle třídy přesnosti
 * a délky/úhlu spoje (orientační hodnoty EN 12020-2 / ISO 2768-m).
 */
export function generateFiveAxisToleranceSpec(
  sectionHeightMm: number,
  toleranceClass: ToleranceClass = 'medium',
  coatingThicknessUm = 80,
): FiveAxisToleranceSpec {
  const factor = toleranceClass === 'fine' ? 0.6 : toleranceClass === 'coarse' ? 1.5 : 1.0;
  const lengthToleranceMm = Math.round(Math.max(0.15, (0.25 + sectionHeightMm * 0.002) * factor) * 1000) / 1000;
  const angleToleranceDeg = Math.round(0.15 * factor * 1000) / 1000;
  const flatnessToleranceMm = Math.round(0.12 * factor * 1000) / 1000;
  // Kompenzace laku: 2 stěny v kontaktu (obě lakované strany)
  const coatingAllowanceMm = Math.round(((Math.max(0, coatingThicknessUm) * 2) / 1000) * 10000) / 10000;
  const recommendedFeedMmMin = toleranceClass === 'fine' ? 1200 : toleranceClass === 'coarse' ? 2400 : 1800;

  return {
    toleranceClass,
    lengthToleranceMm,
    angleToleranceDeg,
    flatnessToleranceMm,
    coatingAllowanceMm,
    recommendedFeedMmMin,
  };
}

/**
 * Vygeneruje 5-osý NC/G-kód pro frézování pokosového (miter) spoje s automatickými
 * tolerancemi a kompenzací tloušťky práškového laku.
 */
export function generateFiveAxisJointNcProgram(
  spec: JointConnectionBindingSpec,
): GeneratedJointNcProgram {
  const tolerances = generateFiveAxisToleranceSpec(
    spec.sectionHeightMm,
    spec.toleranceClass ?? 'medium',
    spec.coatingThicknessUm ?? 80,
  );
  const toolRadius = Math.max(0, spec.toolDiameterMm ?? 10) * 0.5;
  const rpm = Math.max(1000, spec.spindleRpm ?? 16000);
  const safeZ = Math.max(spec.nodePositionMm[2] + 40, spec.safeZMm ?? 55);
  const miterAngle =
    spec.kind === 'miter_45' ? 45 : Math.max(15, Math.min(75, spec.intersectionAngleDeg * 0.5));
  const cAngle = spec.kind === 'tee_coped' ? 90 : miterAngle;
  const aAngle = spec.kind === 'tee_coped' ? 0 : 90 - miterAngle;

  // Celkové odsazení dráhy = poloměr nástroje + kompenzace laku
  const compensatedCutOffsetMm = Math.round((toolRadius + tolerances.coatingAllowanceMm) * 1000) / 1000;
  const [x0, y0, z0] = spec.nodePositionMm;
  const f = tolerances.recommendedFeedMmMin;

  const lines = [
    `(JOINT ${spec.jointId} | PROFILE ${spec.profileCode} | ${spec.kind.toUpperCase()})`,
    `(TOL L=±${tolerances.lengthToleranceMm}mm A=±${tolerances.angleToleranceDeg}deg FLAT=${tolerances.flatnessToleranceMm}mm)`,
    `(COATING_COMP=${tolerances.coatingAllowanceMm}mm TOOL_OFFSET=${compensatedCutOffsetMm}mm)`,
    'G90 G21 G17',
    `S${rpm} M3`,
    `G0 X${(x0 + compensatedCutOffsetMm).toFixed(3)} Y${y0.toFixed(3)} Z${safeZ.toFixed(3)} A${aAngle.toFixed(2)} C${cAngle.toFixed(2)}`,
    `G1 Z${z0.toFixed(3)} F${Math.round(f * 0.35)}`,
    `G1 X${(x0 + compensatedCutOffsetMm).toFixed(3)} Y${(y0 + spec.sectionWidthMm).toFixed(3)} Z${(z0 - spec.targetCutDepthMm).toFixed(3)} A${aAngle.toFixed(2)} C${cAngle.toFixed(2)} F${f}`,
    `G0 Z${safeZ.toFixed(3)}`,
    'M5',
    'M30',
  ];

  return {
    jointId: spec.jointId,
    profileCode: spec.profileCode,
    tolerances,
    gcode: lines.join('\n'),
    lineCount: lines.length,
    compensatedCutOffsetMm,
    formatNotice: 'obecný 5-osý NC formát — před spuštěním ověřit pro konkrétní stroj a postprocesor',
  };
}
