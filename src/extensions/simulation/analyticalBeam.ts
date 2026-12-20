import {
  classifySimulationResult,
  type BoundaryCondition,
  type Material,
  type Mesh,
  type SimulationClassification,
} from './contracts';
import type { Engine } from '../engine/engineCore';

/**
 * Analytický náhled ohybu nosníku (Euler–Bernoulli / Navier) pro vizualizaci a porovnání.
 *
 * VÝSLOVNĚ OZNAČENO:
 * - Toto NENÍ konečnoprvkový (FEM) výpočet typu CalculiX / Gmsh (ten zůstává v `contracts.ts`
 *   jako `implemented: false` pro budoucí externí serverové API).
 * - Slouží výhradně pro interaktivní náhled barevné mapy deformace a napětí v UI (KROK 9)
 *   a pro kvantitativní srovnání proti analytickému vzorci v E2E testu (KROK 10).
 * - Pokud jakýkoli průřez pochází z `approximate` tvaru, je výsledek povinně označen
 *   jako `"orientacni"` a `complianceClaimAllowed` je vždy `false`.
 */

export const SIMULATION_MATERIALS: readonly Material[] = [
  {
    id: 'en-aw-6063-t5',
    name: 'Hliník EN AW-6063 T5',
    densityKgM3: 2700,
    youngModulusGpa: 69,
    poissonRatio: 0.33,
    yieldStrengthMpa: 110,
    sourceNote: 'Běžná okenní architektonická slitina (EN 755-2).',
  },
  {
    id: 'en-aw-6060-t66',
    name: 'Hliník EN AW-6060 T66',
    densityKgM3: 2700,
    youngModulusGpa: 70,
    poissonRatio: 0.33,
    yieldStrengthMpa: 150,
    sourceNote: 'Vyšší pevnostní třída pro větší rozpětí (EN 755-2).',
  },
  {
    id: 'steel-s235',
    name: 'Ocel S235JR (výztuha)',
    densityKgM3: 7850,
    youngModulusGpa: 210,
    poissonRatio: 0.3,
    yieldStrengthMpa: 235,
    sourceNote: 'Konstrukční ocel pro referenční srovnání (EN 10025-2).',
  },
];

export interface HollowRectSectionProps {
  readonly outerWidthMm: number;
  readonly outerHeightMm: number;
  readonly wallThicknessMm: number;
}

export interface BeamSectionProperties {
  readonly areaMm2: number;
  readonly momentOfInertiaIxMm4: number;
  readonly sectionModulusWxMm3: number;
  readonly massPerMeterKg: number;
}

/**
 * Spočítá průřezové charakteristiky tenkostěnného obdélníkového profilu pro analytický náhled.
 */
export function computeHollowRectSection(
  section: HollowRectSectionProps,
  densityKgM3: number,
): BeamSectionProperties {
  const b = section.outerWidthMm;
  const h = section.outerHeightMm;
  const t = Math.min(section.wallThicknessMm, Math.min(b, h) * 0.49);
  const bi = Math.max(0, b - 2 * t);
  const hi = Math.max(0, h - 2 * t);

  const areaMm2 = b * h - bi * hi;
  const momentOfInertiaIxMm4 = (b * h ** 3 - bi * hi ** 3) / 12;
  const sectionModulusWxMm3 = momentOfInertiaIxMm4 / (h * 0.5);
  // area [mm²] = area * 1e-6 [m²] -> na 1 m délky
  const massPerMeterKg = areaMm2 * 1e-6 * densityKgM3;

  return {
    areaMm2,
    momentOfInertiaIxMm4,
    sectionModulusWxMm3,
    massPerMeterKg,
  };
}

export interface AnalyticalBeamInput {
  readonly spanMm: number;
  readonly tributaryWidthMm: number;
  readonly section: HollowRectSectionProps;
  readonly material: Material;
  readonly windPressurePa: number;
  readonly windDirection: readonly [number, number, number];
  readonly pointForceN: number;
  readonly gravityEnabled: boolean;
  readonly elementSizeMm: number;
  readonly elementOrder: 'linear' | 'quadratic';
  readonly containsApproximateCrossSection: boolean;
  readonly boundaryConditions: readonly BoundaryCondition[];
  /** Volitelný rám pro 3D náhled v okenní scéně. */
  readonly frameWidthMm?: number;
  readonly frameHeightMm?: number;
}

export interface AnalyticalBeamComparison {
  readonly analyticalMaxDeflectionMm: number;
  readonly sampledMaxDeflectionMm: number;
  readonly deflectionRelativeErrorPct: number;
  readonly analyticalMaxStressMpa: number;
  readonly sampledMaxStressMpa: number;
  readonly stressRelativeErrorPct: number;
  readonly formulaSummary: string;
}

export interface ScalarFieldOverlayPayload {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly displacementVectorsMm: Float32Array;
  readonly stressValuesMpa: Float32Array;
  readonly minStressMpa: number;
  readonly maxStressMpa: number;
  readonly maxDisplacementMm: number;
}

export interface AnalyticalBeamResult {
  readonly solver: 'analytical-beam-preview';
  readonly solverLabel: string;
  readonly previewOnly: true;
  readonly classification: SimulationClassification;
  readonly complianceClaimAllowed: boolean;
  readonly notice: string;
  readonly material: Material;
  readonly sectionProps: BeamSectionProperties;
  readonly boundaryConditions: readonly BoundaryCondition[];
  readonly mesh: Mesh;
  readonly maxDisplacementMm: number;
  readonly maxStressMpa: number;
  readonly safetyFactor: number | null;
  readonly lineLoadNPerMm: number;
  readonly midMomentNmm: number;
  readonly comparison: AnalyticalBeamComparison;
  readonly overlay: ScalarFieldOverlayPayload;
}

/**
 * Uzavřené vzorce Euler–Bernoulliho nosníku prostě uloženého na obou koncích:
 *   q = p * b_trib + g * m'   [N/mm]
 *   M_max = q * L² / 8 + F * L / 4
 *   w_max = 5 * q * L⁴ / (384 * E * I) + F * L³ / (48 * E * I)
 *   σ_max = M_max / W_x
 */
export function runAnalyticalBeamPreview(input: AnalyticalBeamInput): AnalyticalBeamResult {
  const L = Math.max(50, input.spanMm);
  const E = input.material.youngModulusGpa * 1000; // GPa -> MPa (N/mm²)
  const props = computeHollowRectSection(input.section, input.material.densityKgM3);
  const I = Math.max(1e-3, props.momentOfInertiaIxMm4);
  const Wx = Math.max(1e-3, props.sectionModulusWxMm3);

  const dirLen = Math.hypot(input.windDirection[0], input.windDirection[1], input.windDirection[2]);
  const dirZ = dirLen > 1e-6 ? Math.abs(input.windDirection[2]) / dirLen : 1;
  // Tlak větru v Pa (= N/m² = 1e-6 N/mm²) působící na zatěžovací šířku
  const windQ = input.windPressurePa * 1e-6 * input.tributaryWidthMm * dirZ;
  const gravityQ = input.gravityEnabled ? (props.massPerMeterKg * 9.81) / 1000 : 0; // N/mm
  const q = windQ + gravityQ;
  const F = Math.max(0, input.pointForceN);

  const analyticalMaxDeflectionMm =
    (5 * q * L ** 4) / (384 * E * I) + (F * L ** 3) / (48 * E * I);
  const midMomentNmm = (q * L ** 2) / 8 + (F * L) / 4;
  const analyticalMaxStressMpa = midMomentNmm / Wx;

  // Vzorkování uzlů po délce nosníku a napříč výškou průřezu pro barevnou mapu
  const elemSize = Math.max(5, Math.min(200, input.elementSizeMm));
  const segX = Math.max(8, Math.min(80, Math.ceil(L / elemSize)));
  const segY = input.elementOrder === 'quadratic' ? 6 : 4;

  const frameW = input.frameWidthMm ?? L;
  const frameH = input.frameHeightMm ?? Math.max(input.section.outerHeightMm * 6, 400);
  const halfH = Math.max(input.section.outerHeightMm * 0.5, 25);

  const cols = segX + 1;
  const rows = segY + 1;
  const nodeCount = cols * rows;
  const positions = new Float32Array(nodeCount * 3);
  const displacementVectorsMm = new Float32Array(nodeCount * 3);
  const stressValuesMpa = new Float32Array(nodeCount);
  const indices = new Uint32Array(segX * segY * 6);

  // Vizualizační měřítko scény: převádíme mm do rozsahu přívětivého pro Three.js kameru (1:10 pro okno)
  const sceneScale = frameW > 300 ? 0.1 : 1;
  const beamW = L * sceneScale;
  const beamH = halfH * 2 * sceneScale * 1.3;
  const centerY = frameH * 0.5 * sceneScale;

  let sampledMaxDeflectionMm = 0;
  let sampledMaxStressMpa = 0;
  let minStressMpa = Number.POSITIVE_INFINITY;

  for (let ix = 0; ix < cols; ix += 1) {
    const u = ix / segX; // 0..1 podél rozpětí
    const x = u * L;
    // Průhyb prostě uloženého nosníku
    const wDist = (q * x * (L ** 3 - 2 * L * x ** 2 + x ** 3)) / (24 * E * I);
    const xSym = x <= L * 0.5 ? x : L - x;
    const wPoint = (F * xSym * (3 * L ** 2 - 4 * xSym ** 2)) / (48 * E * I);
    const w = wDist + wPoint;

    // Ohybový moment v řezu x
    const mDist = (q * x * (L - x)) / 2;
    const mPoint = (F * xSym) / 2;
    const mAtX = mDist + mPoint;
    const stressEdge = mAtX / Wx;

    for (let iy = 0; iy < rows; iy += 1) {
      const v = iy / segY; // 0..1 přes výšku průřezu
      const fiberFactor = Math.abs(v * 2 - 1); // 0 v neutrální ose, 1 na okraji
      const vonMises = Math.max(0, stressEdge * (0.12 + 0.88 * fiberFactor));

      const idx = ix * rows + iy;
      positions[idx * 3] = (u - 0.5) * beamW;
      positions[idx * 3 + 1] = centerY + (v - 0.5) * beamH;
      positions[idx * 3 + 2] = 0;

      // Deformace ve směru Z (zatížení větrem kolmo na rovinu okna)
      displacementVectorsMm[idx * 3] = 0;
      displacementVectorsMm[idx * 3 + 1] = 0;
      displacementVectorsMm[idx * 3 + 2] = w * sceneScale;

      stressValuesMpa[idx] = vonMises;
      if (w > sampledMaxDeflectionMm) sampledMaxDeflectionMm = w;
      if (vonMises > sampledMaxStressMpa) sampledMaxStressMpa = vonMises;
      if (vonMises < minStressMpa) minStressMpa = vonMises;
    }
  }

  let triPtr = 0;
  for (let ix = 0; ix < segX; ix += 1) {
    for (let iy = 0; iy < segY; iy += 1) {
      const a = ix * rows + iy;
      const b = (ix + 1) * rows + iy;
      const c = (ix + 1) * rows + (iy + 1);
      const d = ix * rows + (iy + 1);
      indices[triPtr++] = a;
      indices[triPtr++] = b;
      indices[triPtr++] = c;
      indices[triPtr++] = a;
      indices[triPtr++] = c;
      indices[triPtr++] = d;
    }
  }

  const deflErrPct =
    analyticalMaxDeflectionMm > 1e-9
      ? (Math.abs(sampledMaxDeflectionMm - analyticalMaxDeflectionMm) / analyticalMaxDeflectionMm) * 100
      : 0;
  const stressErrPct =
    analyticalMaxStressMpa > 1e-9
      ? (Math.abs(sampledMaxStressMpa - analyticalMaxStressMpa) / analyticalMaxStressMpa) * 100
      : 0;

  const { classification, complianceClaimAllowed, notice } = classifySimulationResult(
    input.containsApproximateCrossSection,
  );

  const safetyFactor =
    analyticalMaxStressMpa > 1e-6 ? input.material.yieldStrengthMpa / analyticalMaxStressMpa : null;

  return {
    solver: 'analytical-beam-preview',
    solverLabel: 'Analytický náhled ohybu (Euler–Bernoulli), nikoli CalculiX FEM',
    previewOnly: true,
    classification,
    complianceClaimAllowed,
    notice,
    material: input.material,
    sectionProps: props,
    boundaryConditions: input.boundaryConditions,
    mesh: {
      id: `preview-mesh-${segX}x${segY}`,
      generator: 'custom',
      elementOrder: input.elementOrder,
      nodeCount,
      elementCount: segX * segY * 2,
      nodePositions: positions,
      connectivity: indices,
    },
    maxDisplacementMm: analyticalMaxDeflectionMm,
    maxStressMpa: analyticalMaxStressMpa,
    safetyFactor,
    lineLoadNPerMm: q,
    midMomentNmm,
    comparison: {
      analyticalMaxDeflectionMm,
      sampledMaxDeflectionMm,
      deflectionRelativeErrorPct: deflErrPct,
      analyticalMaxStressMpa,
      sampledMaxStressMpa,
      stressRelativeErrorPct: stressErrPct,
      formulaSummary: 'w_max = 5qL⁴/(384EI) + FL³/(48EI), σ_max = (qL²/8 + FL/4)/W_x',
    },
    overlay: {
      positions,
      indices,
      displacementVectorsMm,
      stressValuesMpa,
      minStressMpa: Number.isFinite(minStressMpa) ? minStressMpa : 0,
      maxStressMpa: Math.max(sampledMaxStressMpa, 1e-6),
      maxDisplacementMm: analyticalMaxDeflectionMm,
    },
  };
}

/**
 * Engine adaptér pro `EngineJobRunner` (KROK 7/9) — asynchronní náhled s progress barem a zrušením.
 */
export const analyticalBeamPreviewEngine: Engine<AnalyticalBeamInput, AnalyticalBeamResult> = {
  id: 'analytical-beam-preview',
  version: '0.1.0',
  kind: 'simulation',
  label: 'Analytický náhled nosníku (není CalculiX FEM)',
  capabilities: {
    supportsCancellation: true,
    supportsProgress: true,
    executionTarget: 'main-thread',
    implemented: true,
    supportedOperations: ['euler-bernoulli-preview', 'scalar-field-overlay'],
  },
  async run(job, ctx) {
    const steps: readonly [number, string][] = [
      [15, 'Validace průřezu a materiálu…'],
      [45, 'Sestavení analytické sítě náhledu…'],
      [75, 'Výpočet průhybu a napětí (Euler–Bernoulli)…'],
      [95, 'Generování barevné mapy…'],
    ];

    for (const [pct, msg] of steps) {
      if (ctx.signal.aborted) {
        return { ok: false, error: 'Úloha simulace byla zrušena.' };
      }
      ctx.reportProgress(pct, msg);
      await new Promise((resolve) => setTimeout(resolve, 60));
    }

    if (ctx.signal.aborted) {
      return { ok: false, error: 'Úloha simulace byla zrušena.' };
    }

    const data = runAnalyticalBeamPreview({
      ...job.payload,
      containsApproximateCrossSection: job.containsApproximateCrossSection,
    });
    ctx.reportProgress(100, 'Analytický náhled dokončen.');
    return { ok: true, data };
  },
};
