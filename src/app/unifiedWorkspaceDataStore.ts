import type { ProfileRecord } from '../data/cortizo/schema';
import {
  createAssociativeCortizoEngine,
  type AssociativeCortizoEngine,
  type AssociativeCortizoParameters,
  type AssociativeCortizoSnapshot,
  type AssociativeParamKey,
} from './cortizoAssociativeGraph';

/**
 * Sdílený datový prostor a stavový manažer napříč pracovními prostory
 * (`design`, `simulation`, `manufacture`). Modelovací strom, tepelné simulace,
 * generativní podklady, 5-osé CAM procesory, asociativní kusovníky i výkresová
 * dokumentace sdílejí jednu živou datovou základnu bez nutnosti exportu.
 */

export type UnifiedWorkspaceKind = 'design' | 'simulation' | 'manufacture';

export interface WorkspaceToolDescriptor {
  readonly id: string;
  readonly label_cs: string;
  readonly workspace: UnifiedWorkspaceKind;
  readonly availableWithoutExport: true;
}

export interface UnifiedRevisionRecord {
  readonly revisionId: string;
  readonly revisionNumber: number;
  readonly timestampIso: string;
  readonly note_cs: string;
  readonly params: AssociativeCortizoParameters;
  readonly totalWeightKg: number;
  readonly maxThermalExpansionMm: number;
  readonly totalNcLines: number;
  readonly snapshotHash: string;
}

export interface UnifiedDrawingDocRef {
  readonly docId: string;
  readonly revisionId: string;
  readonly title_cs: string;
  readonly standardRef: string;
  readonly weightKg: number;
  readonly surfaceAreaM2: number;
  readonly thermalBreakStatus_cs: string;
  readonly ncProgramCount: number;
  readonly updatedByParamChange: boolean;
}

export interface UnifiedWorkspaceState {
  readonly activeWorkspace: UnifiedWorkspaceKind;
  readonly activeParams: AssociativeCortizoParameters;
  readonly activeRevisionId: string;
  readonly availableTools: readonly WorkspaceToolDescriptor[];
  readonly snapshot: AssociativeCortizoSnapshot;
  readonly drawingDocs: readonly UnifiedDrawingDocRef[];
  readonly revisions: readonly UnifiedRevisionRecord[];
}

const WORKSPACE_TOOLS: Readonly<Record<UnifiedWorkspaceKind, readonly WorkspaceToolDescriptor[]>> = {
  design: [
    { id: 'tool-profile-tree', label_cs: 'Modelovací strom profilů', workspace: 'design', availableWithoutExport: true },
    { id: 'tool-miter-joints', label_cs: 'Pokosové vazby (Miter / T)', workspace: 'design', availableWithoutExport: true },
    { id: 'tool-generative-opt', label_cs: 'Generativní návrh průřezu', workspace: 'design', availableWithoutExport: true },
  ],
  simulation: [
    { id: 'tool-thermal-breaks', label_cs: 'Izotermy a tepelné mosty', workspace: 'simulation', availableWithoutExport: true },
    { id: 'tool-stiffness-matrix', label_cs: 'Spřažená matice tuhosti', workspace: 'simulation', availableWithoutExport: true },
    { id: 'tool-nonlinear-stress', label_cs: 'Nelineární napjatost', workspace: 'simulation', availableWithoutExport: true },
  ],
  manufacture: [
    { id: 'tool-cam-5axis', label_cs: '5-osé CAM operace a NC kód', workspace: 'manufacture', availableWithoutExport: true },
    { id: 'tool-assoc-bom', label_cs: 'Asociativní kusovník (BOM)', workspace: 'manufacture', availableWithoutExport: true },
    { id: 'tool-drawing-sync', label_cs: 'Výrobní výkresy a tolerance', workspace: 'manufacture', availableWithoutExport: true },
  ],
};

function buildDrawingDocs(
  revisionId: string,
  snapshot: AssociativeCortizoSnapshot,
  updatedByParamChange: boolean,
): readonly UnifiedDrawingDocRef[] {
  return [
    {
      docId: `DWG-${snapshot.assembly.id}`,
      revisionId,
      title_cs: `Výrobní výkres sestavy ${snapshot.assembly.name}`,
      standardRef: snapshot.docsOutput.standardCompliance.join(' / '),
      weightKg: snapshot.bimBundle.totalWeightKg,
      surfaceAreaM2: snapshot.bimBundle.totalSurfaceAreaM2,
      thermalBreakStatus_cs: snapshot.thermalStiffness.withinTolerance
        ? `${snapshot.thermalStiffness.thermalBreakLabel} v toleranci`
        : `${snapshot.thermalStiffness.thermalBreakLabel} mimo toleranci`,
      ncProgramCount: snapshot.camOutput.jointNcPrograms.length,
      updatedByParamChange,
    },
  ];
}

export class UnifiedWorkspaceDataStore {
  private readonly engine: AssociativeCortizoEngine;
  private activeWorkspace: UnifiedWorkspaceKind = 'design';
  private activeParams: AssociativeCortizoParameters;
  private readonly revisions: UnifiedRevisionRecord[] = [];
  private activeRevisionId = '';
  private readonly listeners = new Set<(state: UnifiedWorkspaceState) => void>();

  constructor(input: {
    readonly profiles: readonly ProfileRecord[];
    readonly initialParams: AssociativeCortizoParameters;
    readonly initialWorkspace?: UnifiedWorkspaceKind;
  }) {
    this.activeWorkspace = input.initialWorkspace ?? 'design';
    this.activeParams = { ...input.initialParams };
    this.engine = createAssociativeCortizoEngine({
      profiles: input.profiles,
      initialParams: input.initialParams,
    });
    this.recordRevision('Počáteční revize sdíleného modelu');
  }

  subscribe(listener: (state: UnifiedWorkspaceState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  switchWorkspace(workspace: UnifiedWorkspaceKind): UnifiedWorkspaceState {
    this.activeWorkspace = workspace;
    const state = this.getState(false);
    this.emit(state);
    return state;
  }

  updateSharedParameter(
    param: AssociativeParamKey,
    value: number,
    note_cs?: string,
  ): UnifiedWorkspaceState {
    this.engine.updateParameter(param, value);
    this.activeParams = {
      ...this.activeParams,
      [param]: value,
    };
    this.recordRevision(note_cs ?? `Změna parametru ${param} = ${value}`);
    const state = this.getState(true);
    this.emit(state);
    return state;
  }

  commitRevision(note_cs: string): UnifiedRevisionRecord {
    const rev = this.recordRevision(note_cs);
    this.emit(this.getState(false));
    return rev;
  }

  checkoutRevision(revisionId: string): UnifiedWorkspaceState {
    const target = this.revisions.find((r) => r.revisionId === revisionId);
    if (!target) {
      throw new Error(`Revize "${revisionId}" neexistuje v historii projektu.`);
    }
    this.activeParams = { ...target.params };
    this.engine.updateParameter('widthMm', target.params.widthMm);
    this.engine.updateParameter('heightMm', target.params.heightMm);
    this.engine.updateParameter('ambientTempC', target.params.ambientTempC);
    this.engine.updateParameter('designWindForceN', target.params.designWindForceN);
    this.engine.updateParameter('coatingThicknessUm', target.params.coatingThicknessUm);
    this.activeRevisionId = target.revisionId;

    const state = this.getState(true);
    this.emit(state);
    return state;
  }

  getRevisions(): readonly UnifiedRevisionRecord[] {
    return [...this.revisions];
  }

  getState(updatedByParamChange = false): UnifiedWorkspaceState {
    const snapshot = this.engine.getSnapshot();
    return {
      activeWorkspace: this.activeWorkspace,
      activeParams: { ...this.activeParams },
      activeRevisionId: this.activeRevisionId,
      availableTools: WORKSPACE_TOOLS[this.activeWorkspace],
      snapshot,
      drawingDocs: buildDrawingDocs(this.activeRevisionId, snapshot, updatedByParamChange),
      revisions: [...this.revisions],
    };
  }

  private recordRevision(note_cs: string): UnifiedRevisionRecord {
    const snapshot = this.engine.getSnapshot();
    const nextNum = this.revisions.length + 1;
    const revisionId = `REV-${String(nextNum).padStart(3, '0')}`;
    const record: UnifiedRevisionRecord = {
      revisionId,
      revisionNumber: nextNum,
      timestampIso: new Date().toISOString(),
      note_cs,
      params: { ...this.activeParams },
      totalWeightKg: snapshot.bimBundle.totalWeightKg,
      maxThermalExpansionMm: snapshot.thermalStiffness.maxThermalExpansionMm,
      totalNcLines: snapshot.docsOutput.totalNcLines,
      snapshotHash: snapshot.lastDiff.revisionHash,
    };
    this.revisions.push(record);
    this.activeRevisionId = revisionId;
    return record;
  }

  private emit(state: UnifiedWorkspaceState): void {
    for (const listener of this.listeners) {
      listener(state);
    }
  }
}
