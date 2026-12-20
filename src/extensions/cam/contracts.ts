import type { AssemblyDocument } from '../assembly/schema';
import {
  buildAggregatedCuttingList,
  exportCuttingListToCsv,
  type AggregatedCuttingListRow,
  type CuttingListSummary,
} from './cuttingList';

/**
 * FÁZE 2 — KONTRAKT CAM (KROK 7).
 *
 * VÝSLOVNĚ OZNAČENO:
 * - Typy `Tool`, `Stock`, `Toolpath`, `Machine`, `PostProcessor` jsou v tomto kontraktovém
 *   rozhraní POUZE datové typy bez implementace backendu přes server.
 * - Z funkční části se zde exportuje odvození `CuttingList` z vazeb `miter` / `tee` a export CSV.
 *   (Pozn.: V repozitáři existuje samostatný lokální 2D modul `src/extensions/cam/toolpath2d.ts`
 *   z předchozího kroku 12; kontrakt níže odděluje API budoucího serverového CAM backendu.)
 */

export type CuttingListItem = AggregatedCuttingListRow;
export type CuttingList = CuttingListSummary;

export interface Tool {
  readonly id: string;
  readonly name: string;
  readonly kind: 'saw-blade' | 'end-mill' | 'drill' | 'chamfer-mill';
  readonly diameterMm: number;
  readonly fluteCount?: number;
  readonly maxRpm?: number;
}

export interface Stock {
  readonly id: string;
  readonly profileCode: string;
  readonly lengthMm: number;
  readonly quantityAvailable: number;
  readonly materialId: string;
}

export interface Toolpath {
  readonly id: string;
  readonly operationName: string;
  readonly toolId: string;
  readonly stockId: string;
  readonly movesCount: number;
  readonly estimatedDurationSec: number;
  readonly implemented: false;
}

export interface Machine {
  readonly id: string;
  readonly name: string;
  readonly units: 'mm' | 'inch';
  readonly dialect: 'grbl' | 'fanuc' | 'linuxcnc' | 'iso-generic';
  readonly programStart: readonly string[];
  readonly programEnd: readonly string[];
}

export interface PostProcessor {
  readonly id: string;
  readonly machine: Machine;
  readonly implemented: false;
  emitProgram(toolpaths: readonly Toolpath[]): Promise<string>;
}

/**
 * Odvodí cutting list z vazeb `miter` a `tee` v sestavě.
 */
export function deriveContractCuttingList(assembly: AssemblyDocument): CuttingList {
  return buildAggregatedCuttingList(assembly);
}

/**
 * Exportuje cutting list do CSV (pouze odvození seznamu a CSV).
 */
export function exportContractCuttingListCsv(cuttingList: CuttingList): string {
  return exportCuttingListToCsv(cuttingList);
}
