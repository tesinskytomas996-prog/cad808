import type { ProfileRecord } from '../data/cortizo/schema';
import {
  CortizoThermalBridgeCalculator,
  type ThermalDeformationMatrixResult,
} from '../data/cortizo/thermalBridgeCalculator';
import {
  BarrierManager,
  type ProjectModuleTag,
} from './barrierManager';
import { ASSOCIATIVE_NODE_IDS, type AssociativeCortizoParameters, type AssociativeParamKey } from './cortizoAssociativeGraph';
import { CortizoAssociativeHistory } from './cortizoAssociativeHistory';
import {
  UnifiedWorkspaceDataStore,
  type UnifiedWorkspaceKind,
  type UnifiedWorkspaceState,
} from './unifiedWorkspaceDataStore';

/**
 * Sjednocený kontext projektu (`ProjectContext`) sdružující:
 * - parametrický model sestavy a profilů Cortizo (B-Rep metadata / `ProfileBoundary`),
 * - asociativní modelovací historii (Undo/Redo),
 * - termomechanickou simulaci a srovnávací referenci 4×4 deformační matice pro WebGPU shader,
 * - 5-osé CAM operace a asociativní kusovníky s výkresovou dokumentací,
 * - synchronizační bariéry (`BarrierManager`) s verzovanými tagy a detekcí cyklů.
 */

export interface DeformMatrixShaderReference {
  readonly bindGroup: 1;
  readonly binding: 0;
  readonly matrixColMajor: Float32Array;
  readonly thermalBowMm: number;
  readonly gradientDeltaT: number;
  readonly versionTag: string;
}

export interface ProjectContextSnapshot {
  readonly workspaceState: UnifiedWorkspaceState;
  readonly historyLength: number;
  readonly versionTags: Readonly<Record<ProjectModuleTag, string>>;
  readonly deformMatrixRef: DeformMatrixShaderReference;
  readonly cycleFree: boolean;
  readonly activeLockCount: number;
}

export class ProjectContext {
  readonly barrierManager: BarrierManager;
  readonly workspaceStore: UnifiedWorkspaceDataStore;
  readonly history: CortizoAssociativeHistory;
  private readonly thermalCalc = new CortizoThermalBridgeCalculator();
  private txCounter = 0;

  constructor(input: {
    readonly profiles: readonly ProfileRecord[];
    readonly initialParams: AssociativeCortizoParameters;
    readonly primaryJointId?: string;
    readonly initialWorkspace?: UnifiedWorkspaceKind;
  }) {
    if (input.profiles.length === 0) {
      throw new Error('ProjectContext vyžaduje alespoň jeden profil Cortizo.');
    }
    this.barrierManager = new BarrierManager();
    this.workspaceStore = new UnifiedWorkspaceDataStore({
      profiles: input.profiles,
      initialParams: input.initialParams,
      initialWorkspace: input.initialWorkspace ?? 'design',
    });
    this.history = new CortizoAssociativeHistory({
      profile: input.profiles[0]!,
      jointId: input.primaryJointId ?? 'miter-bl',
      initialParams: {
        lengthMm: input.initialParams.widthMm,
        exteriorTempC: input.initialParams.ambientTempC,
        interiorTempC: 21,
        coatingThicknessUm: input.initialParams.coatingThicknessUm,
        miterAngleDeg: 45,
        toleranceClass: input.initialParams.toleranceClass ?? 'medium',
        designLoadN: input.initialParams.designWindForceN,
      },
    });
  }

  /**
   * Provede synchronizovanou transakci pod bariérou: uzamkne dotčené větve DAG,
   * ověří nepřítomnost cyklů, aktualizuje sdílený model, historii i kusovník
   * a posune verzované tagy napříč moduly.
   */
  updateParameterTransaction(
    param: AssociativeParamKey,
    value: number,
    moduleTag: ProjectModuleTag,
    note_cs?: string,
  ): ProjectContextSnapshot {
    this.txCounter += 1;
    const ownerToken = `tx-${this.txCounter}-${param}`;
    const affectedNodeIds = [
      ASSOCIATIVE_NODE_IDS.params,
      ASSOCIATIVE_NODE_IDS.geometry,
      ASSOCIATIVE_NODE_IDS.thermal,
      ASSOCIATIVE_NODE_IDS.bim,
      ASSOCIATIVE_NODE_IDS.cam,
      ASSOCIATIVE_NODE_IDS.docs,
    ];

    const graphNodes = this.workspaceStore.getState().snapshot.assembly
      ? this.getDagNodesForCycleCheck()
      : [];

    this.barrierManager.runWithBarrier({
      nodeIds: affectedNodeIds,
      ownerToken,
      moduleTag,
      graphNodes,
      fn: () => {
        this.workspaceStore.updateSharedParameter(param, value, note_cs);
        if (param === 'widthMm') {
          this.history.applyFeature('profile_resize', note_cs ?? `Změna šířky na ${value} mm`, {
            lengthMm: value,
          });
        } else if (param === 'ambientTempC') {
          this.history.applyFeature('temp_shift', note_cs ?? `Změna teploty na ${value} °C`, {
            exteriorTempC: value,
          });
        } else if (param === 'coatingThicknessUm') {
          this.history.applyFeature(
            'coating_change',
            note_cs ?? `Změna laku na ${value} µm`,
            { coatingThicknessUm: value },
          );
        } else if (param === 'designWindForceN') {
          this.history.applyFeature('temp_shift', note_cs ?? `Změna zatížení větrem na ${value} N`, {
            designLoadN: value,
          });
        }
      },
    });

    // Posun verzovaných tagů pro závislé moduly po úspěšném zápisu
    this.barrierManager.runWithBarrier({
      nodeIds: [ASSOCIATIVE_NODE_IDS.bim, ASSOCIATIVE_NODE_IDS.cam],
      ownerToken: `${ownerToken}-sync-downstream`,
      moduleTag: 'bom',
      fn: () => undefined,
    });
    this.barrierManager.runWithBarrier({
      nodeIds: [ASSOCIATIVE_NODE_IDS.cam],
      ownerToken: `${ownerToken}-sync-cam`,
      moduleTag: 'manufacture',
      fn: () => undefined,
    });

    return this.getSnapshot();
  }

  /**
   * Přepne aktivní pracovní prostor se zachováním konzistentní verze sdíleného stavu.
   */
  switchWorkspace(workspace: UnifiedWorkspaceKind): ProjectContextSnapshot {
    this.workspaceStore.switchWorkspace(workspace);
    return this.getSnapshot();
  }

  /**
   * Vrací srovnávací referenci 4×4 deformační matice pro přímé navázání
   * do WebGPU uniform bufferu (`@group(1) @binding(0)`).
   */
  getDeformMatrixReference(): DeformMatrixShaderReference {
    const state = this.workspaceStore.getState();
    const hist = this.history.getSnapshot();
    const deform: ThermalDeformationMatrixResult =
      this.thermalCalc.computeThermalDeformationMatrix({
        lengthMm: state.activeParams.widthMm,
        sectionHeightMm: hist.boundary.heightMm,
        ctePerK: 23.4e-6,
        exteriorTempC: state.activeParams.ambientTempC,
        interiorTempC: 21,
      });

    return {
      bindGroup: 1,
      binding: 0,
      matrixColMajor: deform.matrixColMajor,
      thermalBowMm: deform.thermalBowMm,
      gradientDeltaT: deform.gradientDeltaT,
      versionTag: this.barrierManager.getVersionTag('simulation'),
    };
  }

  getSnapshot(): ProjectContextSnapshot {
    const workspaceState = this.workspaceStore.getState();
    const cycleResult = this.barrierManager.detectCycles(this.getDagNodesForCycleCheck());
    return {
      workspaceState,
      historyLength: this.history.getTimeline().length,
      versionTags: this.barrierManager.getAllVersionTags(),
      deformMatrixRef: this.getDeformMatrixReference(),
      cycleFree: !cycleResult.hasCycle,
      activeLockCount: this.barrierManager.getActiveLocks().length,
    };
  }

  private getDagNodesForCycleCheck() {
    return this.history.getSnapshot().graph.getActiveRevision().nodes;
  }
}
