import type { AssemblyDocument } from './schema';

/**
 * Příprava dat pro simulaci (FEM) a výrobu (CAM) — Krok 4.
 *
 * UPOZORNĚNÍ (výslovně označeno):
 * - Typy `SimulationModel`, `BoundaryConditionSpec`, `CamWorkpiece`, `CamTool` a `CamToolpathContract`
 *   jsou POUZE datové kontrakty BEZ implementačního výpočtu FEM / CAM.
 * - Funkce `deriveCuttingList(assembly)` je PLNĚ IMPLEMENTOVÁNA (odvozuje délky a úhly řezů).
 */

export interface MaterialSpec {
  readonly id: string;
  readonly name: string;
  readonly densityKgM3: number;
  readonly youngModulusGpa: number;
  readonly poissonRatio: number;
  readonly yieldStrengthMpa: number;
  readonly verificationNote: string;
}

/**
 * Předvolba pro hliníkovou slitinu EN AW-6063 T5 (orientační hodnoty k ověření podle výrobce).
 */
export const EN_AW_6063_T5_MATERIAL: MaterialSpec = {
  id: 'EN-AW-6063-T5',
  name: 'Hliníková slitina EN AW-6063 T5',
  densityKgM3: 2700,
  youngModulusGpa: 69,
  poissonRatio: 0.33,
  yieldStrengthMpa: 110,
  verificationNote: 'Orientační hodnoty k ověření podle katalogového listu výrobce.',
};

export type BoundaryConditionSpec =
  | {
      readonly id: string;
      readonly kind: 'fixed-support';
      readonly componentId: string;
      readonly faceRef: string;
    }
  | {
      readonly id: string;
      readonly kind: 'force-load';
      readonly componentId: string;
      readonly faceRef: string;
      readonly forceN: readonly [number, number, number];
    }
  | {
      readonly id: string;
      readonly kind: 'wind-pressure';
      readonly componentId: string;
      readonly faceRef: string;
      readonly pressurePa: number;
    }
  | {
      readonly id: string;
      readonly kind: 'gravity';
      readonly accelerationMs2: readonly [number, number, number];
    };

export interface JointMetadata {
  readonly constraintId: string;
  readonly kind: 'rigid' | 'bolted' | 'welded';
  readonly stiffnessNote?: string;
}

/**
 * Datový kontrakt budoucího FEM řešení — POUZE DATA, bez implementace výpočtu.
 */
export interface SimulationModel {
  readonly assemblyId: string;
  readonly components: AssemblyDocument['components'];
  readonly constraints: AssemblyDocument['constraints'];
  readonly materials: Readonly<Record<string, MaterialSpec>>;
  readonly boundaryConditions: readonly BoundaryConditionSpec[];
  readonly joints: readonly JointMetadata[];
  /** Pokud libovolná komponenta používá `approximate` průřez, musí být budoucí výsledek označen jako orientační. */
  readonly containsApproximateProfiles: boolean;
  readonly resultClassification: 'indicative-only' | 'geometry-accurate';
}

export function prepareSimulationModel(
  assembly: AssemblyDocument,
  boundaryConditions: readonly BoundaryConditionSpec[] = [],
  joints: readonly JointMetadata[] = [],
): SimulationModel {
  const containsApproximateProfiles = assembly.components.some((c) => c.approximate);
  return {
    assemblyId: assembly.id,
    components: assembly.components,
    constraints: assembly.constraints,
    materials: { [EN_AW_6063_T5_MATERIAL.id]: EN_AW_6063_T5_MATERIAL },
    boundaryConditions,
    joints,
    containsApproximateProfiles,
    resultClassification: containsApproximateProfiles ? 'indicative-only' : 'geometry-accurate',
  };
}

export interface CuttingListEntry {
  readonly componentId: string;
  readonly name: string;
  readonly profileCode: string;
  readonly lengthMm: number;
  readonly startCutAngleDeg: number;
  readonly endCutAngleDeg: number;
  readonly quantity: number;
  readonly approximate: boolean;
}

/**
 * Odvodí výrobní řezný plán (cutting list) z komponent a vazeb `miter` / `tee`.
 */
export function deriveCuttingList(assembly: AssemblyDocument): CuttingListEntry[] {
  const angles = new Map<string, { start: number; end: number }>();
  for (const comp of assembly.components) {
    angles.set(comp.id, { start: 90, end: 90 });
  }

  for (const c of assembly.constraints) {
    if (c.kind === 'miter' && c.entityB) {
      const a = angles.get(c.entityA.componentId);
      const b = angles.get(c.entityB.componentId);
      if (a) a[c.endA] = c.miterAngleDeg;
      if (b) b[c.endB] = c.miterAngleDeg;
    } else if (c.kind === 'tee') {
      const a = angles.get(c.entityA.componentId);
      if (a) a[c.transomEnd] = c.cutAngleDeg;
    }
  }

  return assembly.components.map((comp) => {
    const a = angles.get(comp.id) ?? { start: 90, end: 90 };
    return {
      componentId: comp.id,
      name: comp.name,
      profileCode: comp.profileCode,
      lengthMm: comp.lengthMm,
      startCutAngleDeg: a.start,
      endCutAngleDeg: a.end,
      quantity: 1,
      approximate: comp.approximate,
    };
  });
}

/* === POUZE DATOVÉ KONTRAKTY PRO BUDOUCÍ CAM BACKEND (BEZ IMPLEMENTACE) === */

export interface CamTool {
  readonly id: string;
  readonly name: string;
  readonly diameterMm: number;
  readonly kind: 'saw-blade' | 'end-mill' | 'drill';
}

export interface CamWorkpiece {
  readonly componentId: string;
  readonly stockLengthMm: number;
  readonly profileCode: string;
}

export interface CamToolpathContract {
  readonly toolId: string;
  readonly workpieceId: string;
  readonly operation: 'miter-cut' | 'straight-cut' | 'drainage-slot' | 'drill';
  readonly implemented: false;
}
