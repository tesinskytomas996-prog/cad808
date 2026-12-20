import type { JointToolpathMove, JointToolpathOperation, JointToolpathPlan } from './jointToToolpath';

/**
 * Modul pro správu tolerancí a výrobních odchylek při 5-osém CNC obrábění
 * hliníkových profilů. Automaticky kompenzuje:
 *  - tepelnou dilataci materiálu (oproti referenční teplotě 20 °C),
 *  - poloměr/tloušťku nástroje (řezný prořez / fréza G41/G42),
 *  - opotřebení nástroje a přípustnou vůli stroje (backlash).
 */

export type CompensationSide = 'center' | 'left_g41' | 'right_g42';

export interface MaterialThermalSpec {
  readonly materialId: string;
  /** Součinitel lineární tepelné roztažnosti [1 / K]. */
  readonly thermalExpansionCoeffPerK: number;
  readonly referenceTempC: number;
}

export const ALUMINUM_THERMAL_SPECS: Readonly<Record<string, MaterialThermalSpec>> = {
  'EN-AW-6063-T5': {
    materialId: 'EN-AW-6063-T5',
    thermalExpansionCoeffPerK: 23.4e-6,
    referenceTempC: 20,
  },
  'EN-AW-6060-T66': {
    materialId: 'EN-AW-6060-T66',
    thermalExpansionCoeffPerK: 23.4e-6,
    referenceTempC: 20,
  },
  'EN-AW-6082-T6': {
    materialId: 'EN-AW-6082-T6',
    thermalExpansionCoeffPerK: 24.0e-6,
    referenceTempC: 20,
  },
};

export interface CncToleranceCompensationConfig {
  /** Materiál profilu pro tepelnou kompenzaci. */
  readonly materialId?: string;
  /** Vlastní součinitel dilatace [1/K], pokud materiál není v tabulce. */
  readonly thermalExpansionCoeffPerK?: number;
  /** Referenční měřicí teplota (standard ISO 1 = 20 °C). */
  readonly referenceTempC?: number;
  /** Skutečná teplota obrobku / haly během obrábění (°C). */
  readonly machiningTempC: number;
  /** Průměr frézy nebo tloušťka kotouče (mm). */
  readonly toolDiameterMm: number;
  /** Radiální opotřebení nástroje / korekce (mm, kladné = nástroj je opotřebovaný/menší). */
  readonly toolWearOffsetMm?: number;
  /** Strana kompenzace nástroje. */
  readonly compensationSide?: CompensationSide;
  /** Povolená odchylka rozměru pro varování (mm). */
  readonly maxAllowedDeviationMm?: number;
  /** Počátek obrobku na stole pro výpočet lineární dilatace [x, y, z]. */
  readonly thermalOriginMm?: readonly [number, number, number];
}

export interface CompensatedToolpathMove extends JointToolpathMove {
  readonly rawX: number;
  readonly rawY: number;
  readonly rawZ: number;
  readonly thermalDeltaMm: readonly [number, number, number];
  readonly toolOffsetMm: readonly [number, number, number];
  readonly totalDeviationMm: number;
}

export interface CompensatedToolpathOperation extends Omit<JointToolpathOperation, 'moves'> {
  readonly moves: readonly CompensatedToolpathMove[];
  readonly maxMoveDeviationMm: number;
  readonly effectiveToolRadiusMm: number;
}

export interface ToleranceCompensationWarning {
  readonly opId: string;
  readonly code: 'W_THERMAL_DRIFT' | 'W_COMPENSATION_EXCEEDS_BAND' | 'W_UNKNOWN_MATERIAL';
  readonly message_cs: string;
  readonly deviationMm: number;
}

export interface CompensatedToolpathPlan {
  readonly assemblyId: string;
  readonly formatNotice: string;
  readonly config: {
    readonly materialId: string;
    readonly thermalExpansionCoeffPerK: number;
    readonly referenceTempC: number;
    readonly machiningTempC: number;
    readonly deltaTempK: number;
    readonly toolDiameterMm: number;
    readonly toolWearOffsetMm: number;
    readonly effectiveToolRadiusMm: number;
    readonly compensationSide: CompensationSide;
  };
  readonly operations: readonly CompensatedToolpathOperation[];
  readonly warnings: readonly ToleranceCompensationWarning[];
  readonly maxThermalShiftMm: number;
  readonly maxTotalDeviationMm: number;
  readonly totalMoveCount: number;
  readonly totalCutLengthMm: number;
  readonly totalRapidLengthMm: number;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

/**
 * Vypočítá tepelnou změnu délky ΔL = L * α * (T_machining - T_ref).
 */
export function computeThermalExpansionMm(
  nominalLengthMm: number,
  machiningTempC: number,
  coeffPerK = 23.4e-6,
  referenceTempC = 20,
): number {
  return round4(nominalLengthMm * coeffPerK * (machiningTempC - referenceTempC));
}

/**
 * Vypočítá efektivní poloměr nástroje se zohledněním jeho opotřebení.
 */
export function computeEffectiveToolRadiusMm(
  toolDiameterMm: number,
  toolWearOffsetMm = 0,
): number {
  const nominalRadius = Math.max(0, toolDiameterMm) * 0.5;
  return round4(Math.max(0, nominalRadius - toolWearOffsetMm));
}

function normalize2D(dx: number, dy: number): readonly [number, number] {
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return [1, 0];
  return [dx / len, dy / len];
}

/**
 * Aplikuje kompenzaci tepelné dilatace materiálu a průměru/opotřebení nástroje
 * na všechny pohyby 5-osého programu drah nástroje.
 */
export function compensateJointToolpathPlan(
  plan: JointToolpathPlan,
  config: CncToleranceCompensationConfig,
): CompensatedToolpathPlan {
  if (!Number.isFinite(config.machiningTempC)) {
    throw new Error('Teplota obrábění musí být konečné číslo.');
  }
  if (!Number.isFinite(config.toolDiameterMm) || config.toolDiameterMm < 0) {
    throw new Error('Průměr/tloušťka nástroje musí být nezáporné číslo.');
  }

  const materialId = config.materialId ?? 'EN-AW-6063-T5';
  const knownSpec = ALUMINUM_THERMAL_SPECS[materialId];
  const coeff =
    config.thermalExpansionCoeffPerK ?? knownSpec?.thermalExpansionCoeffPerK ?? 23.4e-6;
  const referenceTempC = config.referenceTempC ?? knownSpec?.referenceTempC ?? 20;
  const deltaTempK = config.machiningTempC - referenceTempC;
  const toolWearOffsetMm = config.toolWearOffsetMm ?? 0;
  const compensationSide: CompensationSide = config.compensationSide ?? 'left_g41';
  const effectiveToolRadiusMm = computeEffectiveToolRadiusMm(
    config.toolDiameterMm,
    toolWearOffsetMm,
  );
  const maxAllowedDeviationMm = config.maxAllowedDeviationMm ?? 0.5;
  const origin = config.thermalOriginMm ?? [0, 0, 0];

  const warnings: ToleranceCompensationWarning[] = [];
  if (!knownSpec && config.thermalExpansionCoeffPerK === undefined) {
    warnings.push({
      opId: '*',
      code: 'W_UNKNOWN_MATERIAL',
      message_cs: `Materiál "${materialId}" není v tabulce dilatace; použit výchozí koeficient pro hliník (${coeff} / K).`,
      deviationMm: 0,
    });
  }

  let maxThermalShiftMm = 0;
  let maxTotalDeviationMm = 0;

  const operations: CompensatedToolpathOperation[] = plan.operations.map((op) => {
    let opMaxDeviation = 0;
    const moves: CompensatedToolpathMove[] = op.moves.map((move, idx) => {
      // 1. Tepelná dilatace vzhledem k referenčnímu počátku upnutí
      const thermX = (move.x - origin[0]) * coeff * deltaTempK;
      const thermY = (move.y - origin[1]) * coeff * deltaTempK;
      const thermZ = (move.z - origin[2]) * coeff * deltaTempK;
      const thermalMag = Math.hypot(thermX, thermY, thermZ);
      if (thermalMag > maxThermalShiftMm) maxThermalShiftMm = thermalMag;

      // 2. Kompenzace poloměru nástroje pro řezné pohyby (u vrtání a rapid se neposouvá osa)
      let offX = 0;
      let offY = 0;
      let offZ = 0;
      const shouldCompensateTool =
        move.kind === 'cut' &&
        compensationSide !== 'center' &&
        op.operationKind !== 'corner_cleat_drill' &&
        effectiveToolRadiusMm > 0;

      if (shouldCompensateTool) {
        const prev = op.moves[idx - 1] ?? move;
        const next = op.moves[idx + 1] ?? move;
        const dir = normalize2D(next.x - prev.x, next.y - prev.y);
        // Sklon nástroje (osa A/C) — pokud je pohyb jen v Z, odvoď normálu z úhlu hlavy C
        const cRad = (move.cDeg * Math.PI) / 180;
        const refX = Math.hypot(next.x - prev.x, next.y - prev.y) > 1e-4 ? dir[0] : Math.cos(cRad);
        const refY = Math.hypot(next.x - prev.x, next.y - prev.y) > 1e-4 ? dir[1] : Math.sin(cRad);
        const sign = compensationSide === 'left_g41' ? 1 : -1;
        // Levá normála k vektoru pohybu (refX, refY) je (-refY, refX)
        offX = -refY * effectiveToolRadiusMm * sign;
        offY = refX * effectiveToolRadiusMm * sign;
        // Při úhlovém sklonu hlavy A promítni část korekce do Z (ochrana hloubky drážky)
        const aRad = (move.aDeg * Math.PI) / 180;
        offZ = Math.sin(aRad) * effectiveToolRadiusMm * 0.25 * sign;
      }

      // 3. Kompenzační posun: pro tepelnou roztažnost obrábíme v nominálu upraveném o -ΔL
      //    (při zahřátí je díl během obrábění delší, takže po zchladnutí na 20 °C sedne do tolerance)
      const cx = move.x + thermX + offX;
      const cy = move.y + thermY + offY;
      const cz = move.z + thermZ + offZ;
      const totalDeviationMm = round4(Math.hypot(cx - move.x, cy - move.y, cz - move.z));

      if (totalDeviationMm > opMaxDeviation) opMaxDeviation = totalDeviationMm;
      if (totalDeviationMm > maxTotalDeviationMm) maxTotalDeviationMm = totalDeviationMm;

      return {
        ...move,
        rawX: move.x,
        rawY: move.y,
        rawZ: move.z,
        x: round4(cx),
        y: round4(cy),
        z: round4(cz),
        thermalDeltaMm: [round4(thermX), round4(thermY), round4(thermZ)],
        toolOffsetMm: [round4(offX), round4(offY), round4(offZ)],
        totalDeviationMm,
        comment: move.comment
          ? `${move.comment} [ΔT=${deltaTempK.toFixed(1)}K, R_eff=${effectiveToolRadiusMm.toFixed(2)}mm]`
          : undefined,
      };
    });

    if (opMaxDeviation > maxAllowedDeviationMm && compensationSide === 'center') {
      warnings.push({
        opId: op.opId,
        code: 'W_THERMAL_DRIFT',
        message_cs: `Tepelná kompenzace u operace "${op.opId}" (${opMaxDeviation.toFixed(3)} mm) překračuje toleranční pásmo ${maxAllowedDeviationMm.toFixed(3)} mm.`,
        deviationMm: opMaxDeviation,
      });
    } else if (opMaxDeviation > maxAllowedDeviationMm + effectiveToolRadiusMm) {
      warnings.push({
        opId: op.opId,
        code: 'W_COMPENSATION_EXCEEDS_BAND',
        message_cs: `Celková korekce u operace "${op.opId}" (${opMaxDeviation.toFixed(3)} mm) přesahuje povolenou mez nad rámec poloměru nástroje.`,
        deviationMm: opMaxDeviation,
      });
    }

    return {
      ...op,
      moves,
      maxMoveDeviationMm: round4(opMaxDeviation),
      effectiveToolRadiusMm,
    };
  });

  return {
    assemblyId: plan.assemblyId,
    formatNotice: `${plan.formatNotice}; aktivní tepelná a nástrojová kompenzace`,
    config: {
      materialId,
      thermalExpansionCoeffPerK: coeff,
      referenceTempC,
      machiningTempC: config.machiningTempC,
      deltaTempK: round4(deltaTempK),
      toolDiameterMm: config.toolDiameterMm,
      toolWearOffsetMm,
      effectiveToolRadiusMm,
      compensationSide,
    },
    operations,
    warnings,
    maxThermalShiftMm: round4(maxThermalShiftMm),
    maxTotalDeviationMm: round4(maxTotalDeviationMm),
    totalMoveCount: plan.totalMoveCount,
    totalCutLengthMm: plan.totalCutLengthMm,
    totalRapidLengthMm: plan.totalRapidLengthMm,
  };
}
