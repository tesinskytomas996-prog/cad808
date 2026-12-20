import type { AssemblyDocument } from './schema';
import type { AttachedHardwareEntry } from './bomSerializer';
import {
  optimizeBarCutting,
  type BarOptimizationParams,
  type BarOptimizationPiece,
  type BarOptimizationSummary,
} from '../manufacturing/barOptimization';
import {
  DEFAULT_HARDWARE_DEDUCTIONS,
  type JointHardwareKind,
} from '../manufacturing/miterCutGenerator';

/**
 * Asociativní kusovník (BOM) s přímou vazbou na geometrický model sestavy.
 * Při každé změně rozměrů v reálném čase přepočítá čisté i hrubé délky profilů,
 * optimalizuje řezný plán tyčí a aktualizuje seznam spojovacího materiálu i těsnění.
 */

export interface AssociativeBomProfileLine {
  readonly componentId: string;
  readonly name: string;
  readonly profileCode: string;
  readonly materialId: string;
  readonly quantity: number;
  readonly nominalLengthMm: number;
  readonly netLengthMm: number;
  readonly grossLengthMm: number;
  readonly hardwareDeductionMm: number;
  readonly machiningAllowanceMm: number;
  readonly startCutAngleDeg: number;
  readonly endCutAngleDeg: number;
  readonly estimatedWeightKg: number;
  readonly approximate: boolean;
}

export interface AssociativeFastenerItem {
  readonly id: string;
  readonly name_cs: string;
  readonly kind: 'corner_cleat' | 'tee_connector' | 'screw' | 'hardware_screw';
  readonly unit: 'ks';
  readonly quantity: number;
  readonly basisNote_cs: string;
}

export interface AssociativeGasketItem {
  readonly id: string;
  readonly name_cs: string;
  readonly kind: 'outer_seal' | 'central_seal' | 'glazing_gasket';
  readonly unit: 'm';
  readonly lengthM: number;
  readonly basisNote_cs: string;
}

export interface AssociativeBomOptions {
  readonly stockBarLengthMm?: number;
  readonly kerfMm?: number;
  readonly minRemnantMm?: number;
  readonly linearWeightGPerM?: number;
  readonly defaultMachiningAllowanceMm?: number;
  readonly hardwareKindByComponent?: Readonly<Record<string, JointHardwareKind>>;
}

export interface AssociativeBomSnapshot {
  readonly version: number;
  readonly assemblyId: string;
  readonly assemblyName: string;
  readonly updatedAtIso: string;
  readonly dimensionsMm: {
    readonly widthMm: number;
    readonly heightMm: number;
  };
  readonly profileLines: readonly AssociativeBomProfileLine[];
  readonly cuttingPlan: BarOptimizationSummary;
  readonly fasteners: readonly AssociativeFastenerItem[];
  readonly gaskets: readonly AssociativeGasketItem[];
  readonly attachedHardwareCount: number;
  readonly totals: {
    readonly totalNetLengthM: number;
    readonly totalGrossLengthM: number;
    readonly totalWeightKg: number;
    readonly stockBarsCount: number;
    readonly utilizationPct: number;
    readonly totalRemnantMm: number;
    readonly totalFastenerPieces: number;
    readonly totalGasketLengthM: number;
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function computeAssemblyBounds(assembly: AssemblyDocument): { widthMm: number; heightMm: number } {
  const rails = assembly.components.filter((c) => c.id.includes('rail') || c.id.includes('transom'));
  const stiles = assembly.components.filter((c) => c.id.includes('stile'));

  const widthMm =
    rails.length > 0
      ? Math.max(...rails.map((c) => c.lengthMm))
      : Math.max(...assembly.components.map((c) => c.lengthMm));
  const heightMm =
    stiles.length > 0
      ? Math.max(...stiles.map((c) => c.lengthMm))
      : Math.max(...assembly.components.map((c) => c.lengthMm));

  return { widthMm: round2(widthMm), heightMm: round2(heightMm) };
}

/**
 * Čistý jednorázový výpočet asociativního BOM snímku ze sestavy.
 */
export function computeAssociativeBom(
  assembly: AssemblyDocument,
  attachedHardware: readonly AttachedHardwareEntry[] = [],
  options: AssociativeBomOptions = {},
  version = 1,
): AssociativeBomSnapshot {
  const barParams: BarOptimizationParams = {
    barLengthMm: options.stockBarLengthMm ?? 6000,
    kerfMm: options.kerfMm ?? 3.2,
    minRemnantMm: options.minRemnantMm ?? 500,
  };
  const linearWeightKgPerM = (options.linearWeightGPerM ?? 1250) / 1000;
  const baseAllowanceMm = options.defaultMachiningAllowanceMm ?? 2.0;

  // Odvození úhlů z vazeb sestavy
  const startAngles = new Map<string, number>();
  const endAngles = new Map<string, number>();
  let miterJointCount = 0;
  let teeJointCount = 0;

  for (const constraint of assembly.constraints) {
    if (constraint.kind === 'miter') {
      miterJointCount += 1;
      if (constraint.endA === 'start') startAngles.set(constraint.entityA.componentId, constraint.miterAngleDeg);
      else endAngles.set(constraint.entityA.componentId, constraint.miterAngleDeg);

      if (constraint.endB === 'start') startAngles.set(constraint.entityB.componentId, constraint.miterAngleDeg);
      else endAngles.set(constraint.entityB.componentId, constraint.miterAngleDeg);
    } else if (constraint.kind === 'tee') {
      teeJointCount += 1;
      if (constraint.transomEnd === 'start') startAngles.set(constraint.entityA.componentId, constraint.cutAngleDeg);
      else endAngles.set(constraint.entityA.componentId, constraint.cutAngleDeg);
    }
  }

  // 1. Profily (čistá vs. hrubá délka)
  const profileLines: AssociativeBomProfileLine[] = assembly.components.map((comp) => {
    const hwKind = options.hardwareKindByComponent?.[comp.id] ?? 'none';
    const rule = DEFAULT_HARDWARE_DEDUCTIONS[hwKind];
    const hwDeductionMm = round2(rule.startDeductionMm + rule.endDeductionMm);
    const machiningAllowanceMm = round2(baseAllowanceMm + rule.additionalAllowanceMm);
    const netLengthMm = Math.max(0, round2(comp.lengthMm - hwDeductionMm));
    const grossLengthMm = round2(netLengthMm + machiningAllowanceMm + barParams.kerfMm);
    const estimatedWeightKg = round3((grossLengthMm / 1000) * linearWeightKgPerM);

    return {
      componentId: comp.id,
      name: comp.name,
      profileCode: comp.profileCode,
      materialId: comp.materialId,
      quantity: 1,
      nominalLengthMm: round2(comp.lengthMm),
      netLengthMm,
      grossLengthMm,
      hardwareDeductionMm: hwDeductionMm,
      machiningAllowanceMm,
      startCutAngleDeg: startAngles.get(comp.id) ?? 90,
      endCutAngleDeg: endAngles.get(comp.id) ?? 90,
      estimatedWeightKg,
      approximate: comp.approximate,
    };
  });

  // 2. Optimalizace řezného plánu z hrubých délek profilů
  const pieces: BarOptimizationPiece[] = profileLines.map((line) => ({
    id: line.componentId,
    profileCode: line.profileCode,
    lengthMm: line.grossLengthMm,
    startCutAngleDeg: line.startCutAngleDeg,
    endCutAngleDeg: line.endCutAngleDeg,
  }));
  const cuttingPlan = optimizeBarCutting(pieces, barParams);

  // 3. Spojovací materiál (odvozený z počtu spojů a kování)
  const effectiveCornerCleats = miterJointCount;
  const effectiveTeeConnectors = teeJointCount;
  const cornerScrews = effectiveCornerCleats * 2;
  const teeScrews = effectiveTeeConnectors * 4;
  const attachedHwPieces = attachedHardware.reduce((sum, entry) => sum + entry.quantity, 0);
  const hwFixScrews = attachedHwPieces * 6;

  const fasteners: AssociativeFastenerItem[] = [
    ...(effectiveCornerCleats > 0
      ? [
          {
            id: 'fastener_corner_cleat',
            name_cs: 'Rohový spojovník (lisovaný/šroubovaný)',
            kind: 'corner_cleat' as const,
            unit: 'ks' as const,
            quantity: effectiveCornerCleats,
            basisNote_cs: `1 ks na každý pokosový roh (${miterJointCount} rohů)`,
          },
        ]
      : []),
    ...(effectiveTeeConnectors > 0
      ? [
          {
            id: 'fastener_tee_connector',
            name_cs: 'T-spojka příčníku',
            kind: 'tee_connector' as const,
            unit: 'ks' as const,
            quantity: effectiveTeeConnectors,
            basisNote_cs: `1 ks na každý T-spoj (${teeJointCount} spojů)`,
          },
        ]
      : []),
    {
      id: 'fastener_joint_screw',
      name_cs: 'Spojovací šroub nerez A2 (4.2×19)',
      kind: 'screw',
      unit: 'ks',
      quantity: cornerScrews + teeScrews,
      basisNote_cs: '2 ks/roh + 4 ks/T-spoj',
    },
    ...(hwFixScrews > 0
      ? [
          {
            id: 'fastener_hardware_screw',
            name_cs: 'Upevňovací šroub kování (3.9×16)',
            kind: 'hardware_screw' as const,
            unit: 'ks' as const,
            quantity: hwFixScrews,
            basisNote_cs: `6 ks na každou jednotku kování (${attachedHwPieces} ks)`,
          },
        ]
      : []),
  ];

  // 4. Těsnění (odvozené z geometrie/obvodu sestavy s 3% rezervou na smrštění)
  const totalNetLengthMm = profileLines.reduce((sum, line) => sum + line.netLengthMm, 0);
  const totalGrossLengthMm = profileLines.reduce((sum, line) => sum + line.grossLengthMm, 0);
  const gasketWasteFactor = 1.03;

  const outerSealM = round2((totalNetLengthMm / 1000) * gasketWasteFactor);
  const centralSealM = round2((totalNetLengthMm / 1000) * 0.96 * gasketWasteFactor);
  const glazingGasketM = round2((totalNetLengthMm / 1000) * 1.1 * gasketWasteFactor);

  const gaskets: AssociativeGasketItem[] = [
    {
      id: 'gasket_outer_seal',
      name_cs: 'Dorazové těsnění EPDM (vnější)',
      kind: 'outer_seal',
      unit: 'm',
      lengthM: outerSealM,
      basisNote_cs: 'Podle čistého obvodu profilů + 3 % rezerva',
    },
    {
      id: 'gasket_central_seal',
      name_cs: 'Středové těsnění EPDM',
      kind: 'central_seal',
      unit: 'm',
      lengthM: centralSealM,
      basisNote_cs: 'Podle vnitřní drážky rámu + 3 % rezerva',
    },
    {
      id: 'gasket_glazing_wedge',
      name_cs: 'Zasklívací těsnění EPDM',
      kind: 'glazing_gasket',
      unit: 'm',
      lengthM: glazingGasketM,
      basisNote_cs: 'Oboustranný zasklívací obvod + 3 % rezerva',
    },
  ];

  const totalWeightKg = round3(profileLines.reduce((sum, line) => sum + line.estimatedWeightKg, 0));
  const totalFastenerPieces = fasteners.reduce((sum, f) => sum + f.quantity, 0);
  const totalGasketLengthM = round2(gaskets.reduce((sum, g) => sum + g.lengthM, 0));

  return {
    version,
    assemblyId: assembly.id,
    assemblyName: assembly.name,
    updatedAtIso: new Date().toISOString(),
    dimensionsMm: computeAssemblyBounds(assembly),
    profileLines,
    cuttingPlan,
    fasteners,
    gaskets,
    attachedHardwareCount: attachedHwPieces,
    totals: {
      totalNetLengthM: round3(totalNetLengthMm / 1000),
      totalGrossLengthM: round3(totalGrossLengthMm / 1000),
      totalWeightKg,
      stockBarsCount: cuttingPlan.bars.length,
      utilizationPct: round2(cuttingPlan.utilizationPct),
      totalRemnantMm: round2(cuttingPlan.totalRemnantMm),
      totalFastenerPieces,
      totalGasketLengthM,
    },
  };
}

export type AssociativeBomListener = (snapshot: AssociativeBomSnapshot) => void;

/**
 * Živý asociativní správce kusovníku: reaguje na změnu rozměrů nebo celé sestavy
 * a v reálném čase přepočítává profily, řezný plán, spojovací materiál i těsnění.
 */
export class AssociativeBomEngine {
  private assembly: AssemblyDocument;
  private attachedHardware: readonly AttachedHardwareEntry[];
  private options: AssociativeBomOptions;
  private version = 1;
  private snapshot: AssociativeBomSnapshot;
  private readonly listeners = new Set<AssociativeBomListener>();

  constructor(
    initialAssembly: AssemblyDocument,
    attachedHardware: readonly AttachedHardwareEntry[] = [],
    options: AssociativeBomOptions = {},
  ) {
    this.assembly = initialAssembly;
    this.attachedHardware = attachedHardware;
    this.options = options;
    this.snapshot = computeAssociativeBom(
      this.assembly,
      this.attachedHardware,
      this.options,
      this.version,
    );
  }

  getSnapshot(): AssociativeBomSnapshot {
    return this.snapshot;
  }

  getAssembly(): AssemblyDocument {
    return this.assembly;
  }

  subscribe(listener: AssociativeBomListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Aktualizuje rozměry rámu/sestavy a okamžitě přepočítá celý BOM včetně řezného plánu.
   */
  updateDimensions(dimensions: { readonly widthMm?: number; readonly heightMm?: number }): AssociativeBomSnapshot {
    const nextWidth = dimensions.widthMm;
    const nextHeight = dimensions.heightMm;

    const updatedComponents = this.assembly.components.map((comp) => {
      if (nextWidth !== undefined && (comp.id.includes('rail') || comp.id.includes('transom'))) {
        return { ...comp, lengthMm: nextWidth };
      }
      if (nextHeight !== undefined && comp.id.includes('stile')) {
        return { ...comp, lengthMm: nextHeight };
      }
      return comp;
    });

    this.assembly = {
      ...this.assembly,
      components: updatedComponents,
    };

    return this.recompute();
  }

  updateAssembly(
    assembly: AssemblyDocument,
    attachedHardware?: readonly AttachedHardwareEntry[],
    options?: AssociativeBomOptions,
  ): AssociativeBomSnapshot {
    this.assembly = assembly;
    if (attachedHardware !== undefined) {
      this.attachedHardware = attachedHardware;
    }
    if (options !== undefined) {
      this.options = options;
    }
    return this.recompute();
  }

  private recompute(): AssociativeBomSnapshot {
    this.version += 1;
    this.snapshot = computeAssociativeBom(
      this.assembly,
      this.attachedHardware,
      this.options,
      this.version,
    );
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
    return this.snapshot;
  }
}
