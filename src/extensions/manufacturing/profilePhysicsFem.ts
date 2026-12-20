/**
 * Integrovaný fyzikální a 1D konečněprvkový (MKP / FEM) modul pro analýzu
 * chování hliníkového profilu během obrábění:
 *  - průhyb nosníku pod řeznými silami (Euler–Bernoulliho prvky, 2 DOF/uzel: w, θ),
 *  - ohybové napětí a porovnání s mezí kluzu materiálu Rp0.2,
 *  - kombinovaná tepelná roztažnost ΔL = L * α * ΔT,
 *  - výpočet kompenzačního ofsetu nástroje pro potlačení pružného uhnutí profilu.
 */

export interface FemMaterialProperties {
  readonly materialId: string;
  /** Modul pružnosti E (MPa = N/mm²). */
  readonly youngsModulusMPa: number;
  /** Mez kluzu Rp0.2 (MPa). */
  readonly yieldStrengthMPa: number;
  /** Součinitel tepelné roztažnosti (1 / K). */
  readonly thermalExpansionCoeffPerK: number;
}

export const DEFAULT_FEM_MATERIALS: Readonly<Record<string, FemMaterialProperties>> = {
  'EN-AW-6063-T5': {
    materialId: 'EN-AW-6063-T5',
    youngsModulusMPa: 69000,
    yieldStrengthMPa: 110,
    thermalExpansionCoeffPerK: 23.4e-6,
  },
  'EN-AW-6060-T66': {
    materialId: 'EN-AW-6060-T66',
    youngsModulusMPa: 69500,
    yieldStrengthMPa: 160,
    thermalExpansionCoeffPerK: 23.4e-6,
  },
  'EN-AW-6082-T6': {
    materialId: 'EN-AW-6082-T6',
    youngsModulusMPa: 70000,
    yieldStrengthMPa: 250,
    thermalExpansionCoeffPerK: 24.0e-6,
  },
};

export interface ProfileFemAnalysisInput {
  readonly lengthMm: number;
  /** Kvadratický moment průřezu I (mm⁴). */
  readonly secondMomentInertiaMm4: number;
  /** Vzdálenost nejvzdálenějšího vlákna od neutrální osy c (mm) pro výpočet napětí. */
  readonly sectionHalfHeightMm: number;
  readonly materialId?: string;
  readonly material?: FemMaterialProperties;
  /** Pozice svěráků (mm od počátku profilu), kde je průhyb w = 0. */
  readonly clampPositionsMm: readonly number[];
  /** Bodové zatížení od řezné síly F (N, kladné = dolů). */
  readonly cuttingForceN: number;
  /** Pozice působení nástroje (mm od počátku profilu). */
  readonly cuttingPositionMm: number;
  /** Teplota profilu při obrábění (°C) a referenční (°C). */
  readonly machiningTempC?: number;
  readonly referenceTempC?: number;
  /** Počet konečných prvků (default 12). */
  readonly elementCount?: number;
}

export interface FemNodeResult {
  readonly nodeIndex: number;
  readonly xMm: number;
  readonly deflectionMm: number;
  readonly rotationRad: number;
}

export interface ProfileFemAnalysisResult {
  readonly materialId: string;
  readonly nodes: readonly FemNodeResult[];
  readonly maxDeflectionMm: number;
  readonly deflectionAtCutMm: number;
  readonly recommendedToolZCompensationMm: number;
  readonly thermalExpansionMm: number;
  readonly maxBendingMomentNmm: number;
  readonly maxBendingStressMPa: number;
  readonly safetyFactorYield: number;
  readonly withinElasticLimit: boolean;
}

function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const mat = A.map((row, i) => [...row, b[i]!]);

  for (let col = 0; col < n; col += 1) {
    // Částečná pivotace
    let pivotRow = col;
    let maxAbs = Math.abs(mat[col]![col]!);
    for (let r = col + 1; r < n; r += 1) {
      const val = Math.abs(mat[r]![col]!);
      if (val > maxAbs) {
        maxAbs = val;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-12) {
      continue;
    }
    if (pivotRow !== col) {
      const tmp = mat[col]!;
      mat[col] = mat[pivotRow]!;
      mat[pivotRow] = tmp;
    }

    const pivot = mat[col]![col]!;
    for (let r = col + 1; r < n; r += 1) {
      const factor = mat[r]![col]! / pivot;
      for (let c = col; c <= n; c += 1) {
        mat[r]![c] = mat[r]![c]! - factor * mat[col]![c]!;
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r -= 1) {
    let sum = mat[r]![n]!;
    for (let c = r + 1; c < n; c += 1) {
      sum -= mat[r]![c]! * x[c]!;
    }
    const diag = mat[r]![r]!;
    x[r] = Math.abs(diag) < 1e-12 ? 0 : sum / diag;
  }
  return x;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

/**
 * Spočítá průhyb a napětí profilu pomocí 1D Euler–Bernoulliho MKP sítě
 * spolu s tepelnou dilatací a doporučenou kompenzací polohy nástroje.
 */
export function runProfilePhysicsFem(input: ProfileFemAnalysisInput): ProfileFemAnalysisResult {
  if (input.lengthMm <= 0 || input.secondMomentInertiaMm4 <= 0) {
    throw new Error('Délka profilu a moment setrvačnosti I musí být kladné hodnoty.');
  }

  const mat =
    input.material ??
    DEFAULT_FEM_MATERIALS[input.materialId ?? 'EN-AW-6063-T5'] ??
    DEFAULT_FEM_MATERIALS['EN-AW-6063-T5']!;
  const E = mat.youngsModulusMPa;
  const I = input.secondMomentInertiaMm4;

  const numElems = Math.max(4, Math.min(60, Math.round(input.elementCount ?? 12)));
  const coordsSet = new Set<number>([0, input.lengthMm]);
  for (let i = 1; i < numElems; i += 1) {
    coordsSet.add((input.lengthMm * i) / numElems);
  }
  const clampedClamps = input.clampPositionsMm.map((x) =>
    Math.max(0, Math.min(input.lengthMm, x)),
  );
  for (const cx of clampedClamps) coordsSet.add(cx);
  const cutX = Math.max(0, Math.min(input.lengthMm, input.cuttingPositionMm));
  coordsSet.add(cutX);

  const nodeX = [...coordsSet].sort((a, b) => a - b);
  const nodeCount = nodeX.length;
  const dofCount = nodeCount * 2;

  const K: number[][] = Array.from({ length: dofCount }, () => new Array<number>(dofCount).fill(0));
  const F = new Array<number>(dofCount).fill(0);

  // Sestavení globální matice tuhosti z Euler–Bernoulliho prvků
  for (let e = 0; e < nodeCount - 1; e += 1) {
    const Le = nodeX[e + 1]! - nodeX[e]!;
    if (Le < 1e-6) continue;
    const c = (E * I) / (Le * Le * Le);
    const ke = [
      [12 * c, 6 * Le * c, -12 * c, 6 * Le * c],
      [6 * Le * c, 4 * Le * Le * c, -6 * Le * c, 2 * Le * Le * c],
      [-12 * c, -6 * Le * c, 12 * c, -6 * Le * c],
      [6 * Le * c, 2 * Le * Le * c, -6 * Le * c, 4 * Le * Le * c],
    ];
    const map = [e * 2, e * 2 + 1, (e + 1) * 2, (e + 1) * 2 + 1];
    for (let i = 0; i < 4; i += 1) {
      for (let j = 0; j < 4; j += 1) {
        K[map[i]!]![map[j]!] = K[map[i]!]![map[j]!]! + ke[i]![j]!;
      }
    }
  }

  // Bodová řezná síla v uzlu řezu
  const cutNodeIdx = nodeX.reduce(
    (best, x, i) => (Math.abs(x - cutX) < Math.abs(nodeX[best]! - cutX) ? i : best),
    0,
  );
  F[cutNodeIdx * 2] = F[cutNodeIdx * 2]! + input.cuttingForceN;

  // Dirichletovy okrajové podmínky: svěráky omezují průhyb w = 0
  // (při 1 svěráku navíc omezíme natočení θ = 0 jako vetknutí)
  const constrainedDofs = new Set<number>();
  const clampList = clampedClamps.length > 0 ? clampedClamps : [0, input.lengthMm];
  for (const cx of clampList) {
    const idx = nodeX.reduce(
      (best, x, i) => (Math.abs(x - cx) < Math.abs(nodeX[best]! - cx) ? i : best),
      0,
    );
    constrainedDofs.add(idx * 2);
    if (clampList.length === 1) constrainedDofs.add(idx * 2 + 1);
  }

  // Redukce systému pro volné DOF
  const freeDofs: number[] = [];
  for (let d = 0; d < dofCount; d += 1) {
    if (!constrainedDofs.has(d)) freeDofs.push(d);
  }

  const Kff = freeDofs.map((r) => freeDofs.map((c) => K[r]![c]!));
  const Ff = freeDofs.map((r) => F[r]!);
  const Uf = freeDofs.length > 0 ? solveLinearSystem(Kff, Ff) : [];

  const U = new Array<number>(dofCount).fill(0);
  freeDofs.forEach((dof, idx) => {
    U[dof] = Uf[idx]!;
  });

  // Výpočet maximálního ohybového momentu z elementárních uzlových sil
  let maxBendingMomentNmm = 0;
  for (let e = 0; e < nodeCount - 1; e += 1) {
    const Le = nodeX[e + 1]! - nodeX[e]!;
    if (Le < 1e-6) continue;
    const w1 = U[e * 2]!;
    const t1 = U[e * 2 + 1]!;
    const w2 = U[(e + 1) * 2]!;
    const t2 = U[(e + 1) * 2 + 1]!;
    // Zakřivení κ = w''(ξ) na koncích prvku ξ = 0 a ξ = 1
    const m1 = E * I * ((-6 * w1 - 4 * Le * t1 + 6 * w2 - 2 * Le * t2) / (Le * Le));
    const m2 = E * I * ((6 * w1 + 2 * Le * t1 - 6 * w2 + 4 * Le * t2) / (Le * Le));
    maxBendingMomentNmm = Math.max(maxBendingMomentNmm, Math.abs(m1), Math.abs(m2));
  }

  const nodes: FemNodeResult[] = nodeX.map((x, i) => ({
    nodeIndex: i,
    xMm: round4(x),
    deflectionMm: round4(U[i * 2]!),
    rotationRad: round4(U[i * 2 + 1]!),
  }));

  const maxDeflectionMm = round4(
    nodes.reduce((m, nd) => (Math.abs(nd.deflectionMm) > Math.abs(m) ? nd.deflectionMm : m), 0),
  );
  const deflectionAtCutMm = nodes[cutNodeIdx]!.deflectionMm;
  const maxBendingStressMPa = round4(
    (maxBendingMomentNmm * input.sectionHalfHeightMm) / I,
  );
  const safetyFactorYield =
    maxBendingStressMPa > 1e-6 ? round4(mat.yieldStrengthMPa / maxBendingStressMPa) : 999;

  const deltaT = (input.machiningTempC ?? 20) - (input.referenceTempC ?? 20);
  const thermalExpansionMm = round4(input.lengthMm * mat.thermalExpansionCoeffPerK * deltaT);

  return {
    materialId: mat.materialId,
    nodes,
    maxDeflectionMm,
    deflectionAtCutMm,
    // Opačné znaménko pro přímou kompenzaci Z osy nástroje
    recommendedToolZCompensationMm: round4(-deflectionAtCutMm),
    thermalExpansionMm,
    maxBendingMomentNmm: round4(maxBendingMomentNmm),
    maxBendingStressMPa,
    safetyFactorYield,
    withinElasticLimit: maxBendingStressMPa <= mat.yieldStrengthMPa,
  };
}
