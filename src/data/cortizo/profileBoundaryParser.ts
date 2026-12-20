import {
  assertCortizoProfileForDag,
  type CortizoCrossSectionSource,
  type ValidatedCortizoDagProfile,
} from './dagProfileGuards';
import type { Point2D, ProfileRecord } from './schema';

/**
 * Striktně typovaný parser geometrických řezů profilů Cortizo a jejich
 * přímých tepelných mostů. Vypočítává hraniční obálku (`ProfileBoundary`)
 * a izotermické body pro přímé mapování na uzly grafu závislostí.
 */

export type ThermalZoneKind = 'exterior_alu' | 'thermal_break_pa66' | 'interior_alu';

export interface IsothermPoint {
  readonly id: string;
  readonly xMm: number;
  readonly yMm: number;
  readonly zone: ThermalZoneKind;
  readonly temperatureC: number;
  readonly heatFluxNormalized: number;
}

export interface ProfileBoundary {
  readonly profileCode: string;
  readonly system: string;
  readonly widthMm: number;
  readonly heightMm: number;
  readonly depthMm: number;
  readonly outerVertices: readonly Point2D[];
  readonly thermalBreakStartMm: number;
  readonly thermalBreakEndMm: number;
  readonly ptmMm: number;
  readonly hasThermalBreak: boolean;
  readonly thermalBreakMaterial: string;
  readonly conductivityWPerMK: number;
  readonly sourceKind: CortizoCrossSectionSource;
  readonly verifiedFromCatalog: boolean;
  readonly approximate: boolean;
}

export interface ProfileSectionLoadResult {
  readonly validated: ValidatedCortizoDagProfile;
  readonly boundary: ProfileBoundary;
  readonly warnings_cs: readonly string[];
}

export interface ProfileBoundaryDagPayload {
  readonly profileCode: string;
  readonly boundary: ProfileBoundary;
  readonly isotherms: readonly IsothermPoint[];
  readonly exteriorTempC: number;
  readonly interiorTempC: number;
  readonly isothermMinTempC: number;
  readonly isothermMaxTempC: number;
  readonly thermalBridgeRisk: boolean;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * Třída parseru s pevnou typovou kontrolou pro načítání geometrických řezů
 * profilů Cortizo a projekci izotermických bodů přímo do DAG grafu.
 */
export class CortizoProfileBoundaryParser {
  loadGeometricSection(raw: unknown): ProfileSectionLoadResult {
    const validated = assertCortizoProfileForDag(raw);
    const warnings: string[] = [];
    const record = raw as ProfileRecord;

    const rawLoop = record.crossSection?.outerLoop;
    const outerVertices: Point2D[] = [];
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    if (rawLoop && rawLoop.length > 0) {
      for (const seg of rawLoop) {
        const pts: readonly Point2D[] =
          seg.kind === 'arc' ? [seg.start, seg.mid, seg.end] : [seg.start, seg.end];
        for (const p of pts) {
          outerVertices.push([round3(p[0]), round3(p[1])]);
          if (p[0] < minX) minX = p[0];
          if (p[0] > maxX) maxX = p[0];
          if (p[1] < minY) minY = p[1];
          if (p[1] > maxY) maxY = p[1];
        }
      }
    }

    let widthMm: number;
    let heightMm: number;

    if (
      outerVertices.length >= 3 &&
      Number.isFinite(minX) &&
      maxX > minX &&
      maxY > minY
    ) {
      widthMm = round3(maxX - minX);
      heightMm = round3(maxY - minY);
    } else {
      widthMm = round3(validated.depthMm);
      heightMm = round3(Math.max(30, validated.depthMm * 0.7));
      outerVertices.length = 0;
      outerVertices.push(
        [0, 0],
        [widthMm, 0],
        [widthMm, heightMm],
        [0, heightMm],
      );
      warnings.push(
        `Profil "${validated.code}" nemá přesnou 2D konturu — použita náhradní obdélníková obálka ${widthMm}×${heightMm} mm.`,
      );
    }

    const ptmMm = validated.hasThermalBreak
      ? Math.min(widthMm * 0.6, Math.max(8, validated.ptmMm > 0 ? validated.ptmMm : widthMm * 0.32))
      : 0;
    const tbStart = validated.hasThermalBreak ? round3((widthMm - ptmMm) * 0.5) : 0;
    const tbEnd = validated.hasThermalBreak ? round3(tbStart + ptmMm) : 0;

    const boundary: ProfileBoundary = {
      profileCode: validated.code,
      system: validated.system,
      widthMm,
      heightMm,
      depthMm: validated.depthMm,
      outerVertices,
      thermalBreakStartMm: tbStart,
      thermalBreakEndMm: tbEnd,
      ptmMm: round3(ptmMm),
      hasThermalBreak: validated.hasThermalBreak,
      thermalBreakMaterial: validated.thermalBreakMaterial,
      conductivityWPerMK: validated.thermalBreakConductivityWPerMK,
      sourceKind: validated.crossSectionSource,
      verifiedFromCatalog: validated.verifiedFromCatalog,
      approximate: validated.approximate,
    };

    return { validated, boundary, warnings_cs: warnings };
  }

  /**
   * Vypočítá izotermické body napříč hloubkou profilu mezi exteriérem a interiérem.
   * Většina teplotního spádu (~88 %) připadá na polyamidový tepelný most PA66 GF25.
   */
  extractIsothermPoints(
    boundary: ProfileBoundary,
    input: {
      readonly exteriorTempC: number;
      readonly interiorTempC?: number;
      readonly samples?: number;
    },
  ): readonly IsothermPoint[] {
    const tExt = input.exteriorTempC;
    const tInt = input.interiorTempC ?? 21;
    const count = Math.max(5, Math.min(25, Math.floor(input.samples ?? 9)));
    const midY = round3(boundary.heightMm * 0.5);
    const deltaT = tInt - tExt;

    const points: IsothermPoint[] = [];

    for (let i = 0; i < count; i += 1) {
      const ratio = i / (count - 1);
      const xMm = round3(ratio * boundary.widthMm);
      let zone: ThermalZoneKind;
      let tempC: number;
      let flux: number;

      if (!boundary.hasThermalBreak) {
        zone = ratio < 0.5 ? 'exterior_alu' : 'interior_alu';
        tempC = tExt + deltaT * ratio;
        flux = 1.0;
      } else if (xMm < boundary.thermalBreakStartMm) {
        zone = 'exterior_alu';
        const local = boundary.thermalBreakStartMm > 0 ? xMm / boundary.thermalBreakStartMm : 0;
        tempC = tExt + deltaT * 0.06 * local;
        flux = 0.25;
      } else if (xMm <= boundary.thermalBreakEndMm) {
        zone = 'thermal_break_pa66';
        const span = Math.max(1e-6, boundary.thermalBreakEndMm - boundary.thermalBreakStartMm);
        const local = (xMm - boundary.thermalBreakStartMm) / span;
        tempC = tExt + deltaT * (0.06 + 0.88 * local);
        flux = 0.92;
      } else {
        zone = 'interior_alu';
        const span = Math.max(1e-6, boundary.widthMm - boundary.thermalBreakEndMm);
        const local = (xMm - boundary.thermalBreakEndMm) / span;
        tempC = tExt + deltaT * (0.94 + 0.06 * local);
        flux = 0.25;
      }

      points.push({
        id: `${boundary.profileCode}:iso:${i}`,
        xMm,
        yMm: midY,
        zone,
        temperatureC: round3(tempC),
        heatFluxNormalized: round3(flux),
      });
    }

    return points;
  }

  /**
   * Vytvoří kompletní neměnný payload vhodný pro přímé uložení do uzlu DAG grafu.
   */
  mapToBoundaryPayload(
    section: ProfileSectionLoadResult,
    exteriorTempC: number,
    interiorTempC = 21,
  ): ProfileBoundaryDagPayload {
    const isotherms = this.extractIsothermPoints(section.boundary, {
      exteriorTempC,
      interiorTempC,
      samples: 9,
    });
    const temps = isotherms.map((p) => p.temperatureC);
    const isothermMinTempC = Math.min(...temps);
    const isothermMaxTempC = Math.max(...temps);
    const interiorPoint = isotherms[isotherms.length - 1]!;
    // Orientační riziko tepelného mostu/kondenzace na vnitřním líci (< 12.6 °C při chladném exteriéru)
    const thermalBridgeRisk =
      !section.boundary.hasThermalBreak || (exteriorTempC <= 0 && interiorPoint.temperatureC < 12.6);

    return {
      profileCode: section.boundary.profileCode,
      boundary: section.boundary,
      isotherms,
      exteriorTempC,
      interiorTempC,
      isothermMinTempC,
      isothermMaxTempC,
      thermalBridgeRisk,
    };
  }
}
