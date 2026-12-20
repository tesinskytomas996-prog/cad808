import type { AssemblyDocument } from './schema';
import type { KinematicChain } from './kinematics';
import type { HardwareItem } from '../../data/hardware/generatedSchemas';
import { deriveCuttingList, type CuttingListEntry } from './simulationAndCam';

/**
 * Bezpečná serializace stavu sestavy a okamžité promítnutí do Kusovníku (BOM / Bill of Materials)
 * a řezného plánu.
 */

export interface AttachedHardwareEntry {
  readonly hardwareItem: HardwareItem;
  readonly componentId: string;
  readonly gripPointId: string;
  readonly quantity: number;
  readonly status: 'ok' | 'collision_warning' | 'limit_exceeded';
}

export interface BomProfileItem extends CuttingListEntry {
  readonly weightGPerM: number;
  readonly totalWeightKg: number;
}

export interface BomHardwareItem {
  readonly hardwareId: string;
  readonly name_cs: string;
  readonly name_en: string;
  readonly kind: string;
  readonly componentId: string;
  readonly gripPointId: string;
  readonly quantity: number;
  readonly weightLimit_kg?: number | null;
  readonly machiningOpsCount: number;
  readonly status: 'ok' | 'collision_warning' | 'limit_exceeded';
}

export interface AssemblyBillOfMaterials {
  readonly assemblyId: string;
  readonly assemblyName: string;
  readonly generatedAt: string;
  readonly profiles: readonly BomProfileItem[];
  readonly hardware: readonly BomHardwareItem[];
  readonly totals: {
    readonly profileTotalLengthM: number;
    readonly profileTotalWeightKg: number;
    readonly hardwarePiecesCount: number;
    readonly totalMachiningOpsCount: number;
  };
}

export interface SerializedAssemblyState {
  readonly schemaVersion: number;
  readonly assemblyId: string;
  readonly timestamp: string;
  readonly parameters: Readonly<Record<string, number>>;
  readonly assembly: AssemblyDocument;
  readonly kinematicChain: KinematicChain;
  readonly attachedHardware: readonly AttachedHardwareEntry[];
  readonly bom: AssemblyBillOfMaterials;
}

/**
 * Generuje kusovník (BOM) přímo ze stavu sestavy a připojeného hardwaru.
 */
export function generateAssemblyBom(
  assembly: AssemblyDocument,
  attachedHardware: readonly AttachedHardwareEntry[] = [],
  _parameters: Readonly<Record<string, number>> = {},
): AssemblyBillOfMaterials {
  const cuttingList = deriveCuttingList(assembly);

  // Orientační měrná hmotnost standardního profilu Cortizo (cca 1.25 kg/m)
  const defaultLinearWeight = 1250; // g/m

  const profiles: BomProfileItem[] = cuttingList.map((entry) => {
    const totalWeightKg = Math.round(((entry.lengthMm / 1000) * (defaultLinearWeight / 1000) * entry.quantity) * 1000) / 1000;
    return {
      ...entry,
      weightGPerM: defaultLinearWeight,
      totalWeightKg,
    };
  });

  const hardware: BomHardwareItem[] = attachedHardware.map((entry) => ({
    hardwareId: entry.hardwareItem.id,
    name_cs: entry.hardwareItem.name_cs,
    name_en: entry.hardwareItem.name_en,
    kind: entry.hardwareItem.kind,
    componentId: entry.componentId,
    gripPointId: entry.gripPointId,
    quantity: entry.quantity,
    weightLimit_kg: entry.hardwareItem.weightLimit_kg,
    machiningOpsCount: entry.hardwareItem.machiningOps.length,
    status: entry.status,
  }));

  const totalLengthM = Math.round(profiles.reduce((sum, p) => sum + (p.lengthMm * p.quantity) / 1000, 0) * 1000) / 1000;
  const totalWeightKg = Math.round(profiles.reduce((sum, p) => sum + p.totalWeightKg, 0) * 1000) / 1000;
  const hardwareCount = hardware.reduce((sum, h) => sum + h.quantity, 0);
  const machiningOpsCount = hardware.reduce((sum, h) => sum + h.machiningOpsCount * h.quantity, 0);

  return {
    assemblyId: assembly.id,
    assemblyName: assembly.name,
    generatedAt: new Date().toISOString(),
    profiles,
    hardware,
    totals: {
      profileTotalLengthM: totalLengthM,
      profileTotalWeightKg: totalWeightKg,
      hardwarePiecesCount: hardwareCount,
      totalMachiningOpsCount: machiningOpsCount,
    },
  };
}

/**
 * Serializuje stav sestavy, kinematického řetězce a kusovníku do JSON řetězce.
 */
export function serializeAssemblyState(
  assembly: AssemblyDocument,
  kinematicChain: KinematicChain,
  parameters: Readonly<Record<string, number>>,
  attachedHardware: readonly AttachedHardwareEntry[] = [],
): string {
  const bom = generateAssemblyBom(assembly, attachedHardware, parameters);
  const state: SerializedAssemblyState = {
    schemaVersion: 1,
    assemblyId: assembly.id,
    timestamp: new Date().toISOString(),
    parameters,
    assembly,
    kinematicChain,
    attachedHardware,
    bom,
  };
  return JSON.stringify(state, null, 2);
}

/**
 * Deserializuje uložený stav sestavy s ověřením základních vlastností.
 */
export function deserializeAssemblyState(json: string): {
  readonly ok: boolean;
  readonly state?: SerializedAssemblyState;
  readonly error?: string;
} {
  try {
    const parsed = JSON.parse(json) as SerializedAssemblyState;
    if (!parsed || typeof parsed !== 'object' || parsed.schemaVersion !== 1) {
      return { ok: false, error: 'Neplatná verze schématu serializované sestavy.' };
    }
    if (!parsed.assembly || !parsed.kinematicChain) {
      return { ok: false, error: 'Chybí definice sestavy nebo kinematického řetězce.' };
    }
    return { ok: true, state: parsed };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
