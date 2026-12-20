/**
 * FÁZE 3 — POUZE KONTRAKT SIMULACE / FEM (KROK 7).
 *
 * VÝSLOVNĚ OZNAČENO:
 * - Toto jsou VÝHRADNĚ datové typy a API kontrakty pro budoucí externí serverový backend
 *   (např. Gmsh pro síťování a CalculiX pro konečnoprvkové řešení).
 * - Žádný FEM výpočet není v tomto kroku implementován.
 * - BEZPEČNOSTNÍ PRAVIDLO: Pokud libovolný průřez pochází z `approximate` tvaru,
 *   výsledek MUSÍ být označen jako `"orientacni"` a aplikace NESMÍ tvrdit shodu s normami.
 */

export interface Material {
  readonly id: string;
  readonly name: string;
  readonly densityKgM3: number;
  readonly youngModulusGpa: number;
  readonly poissonRatio: number;
  readonly yieldStrengthMpa: number;
  readonly sourceNote: string;
}

export type BoundaryCondition =
  | {
      readonly id: string;
      readonly kind: 'fixed-support';
      readonly targetRef: string;
    }
  | {
      readonly id: string;
      readonly kind: 'force';
      readonly targetRef: string;
      readonly vectorN: readonly [number, number, number];
    }
  | {
      readonly id: string;
      readonly kind: 'pressure';
      readonly targetRef: string;
      readonly pressurePa: number;
    }
  | {
      readonly id: string;
      readonly kind: 'gravity';
      readonly accelerationMs2: readonly [number, number, number];
    };

export interface Mesh {
  readonly id: string;
  readonly generator: 'gmsh' | 'custom';
  readonly elementOrder: 'linear' | 'quadratic';
  readonly nodeCount: number;
  readonly elementCount: number;
  readonly nodePositions: Float32Array;
  readonly connectivity: Uint32Array;
}

export interface SimulationModel {
  readonly modelId: string;
  readonly modelVersion: number;
  readonly materials: readonly Material[];
  readonly boundaryConditions: readonly BoundaryCondition[];
  readonly mesh: Mesh;
  readonly containsApproximateCrossSection: boolean;
}

export type SimulationClassification = 'orientacni' | 'presna-geometrie';

export interface SimulationResult {
  readonly modelId: string;
  readonly solver: 'calculix' | 'external-fem-api';
  readonly nodeDisplacementsMm: Float32Array;
  readonly nodeVonMisesStressMpa: Float32Array;
  readonly maxDisplacementMm: number;
  readonly maxStressMpa: number;
  readonly classification: SimulationClassification;
  /** Vždy `false`, pokud obsahuje jakýkoli náhradní (`approximate`) průřez. */
  readonly complianceClaimAllowed: boolean;
  readonly notice: string;
}

export interface SimulationServerApiContract {
  readonly endpointBaseUrl: string;
  readonly implemented: false;
  generateMesh(modelId: string, elementSizeMm: number): Promise<Mesh>;
  solveStaticStructural(model: SimulationModel): Promise<SimulationResult>;
}

/**
 * Povinná klasifikace výsledku podle původu průřezů.
 * U `approximate` průřezu vždy označí výsledek jako `"orientacni"` a zakáže tvrzení o shodě s normami.
 */
export function classifySimulationResult(containsApproximateCrossSection: boolean): {
  readonly classification: SimulationClassification;
  readonly complianceClaimAllowed: boolean;
  readonly notice: string;
} {
  if (containsApproximateCrossSection) {
    return {
      classification: 'orientacni',
      complianceClaimAllowed: false,
      notice:
        'Výsledek je pouze orientační (obsahuje náhradní/approximate průřez). Nesmí být použit jako důkaz shody s normami.',
    };
  }
  return {
    classification: 'presna-geometrie',
    complianceClaimAllowed: false,
    notice:
      'Přesná geometrie průřezu — i tak je před normovým posouzením nutné ověřit okrajové podmínky, materiály a síť.',
  };
}
