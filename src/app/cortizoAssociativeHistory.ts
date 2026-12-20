import {
  CortizoProfileBoundaryParser,
  type ProfileBoundary,
} from '../data/cortizo/profileBoundaryParser';
import type { ProfileRecord } from '../data/cortizo/schema';
import {
  CortizoThermalBridgeCalculator,
  type ThermalBridgeCalculationResult,
} from '../data/cortizo/thermalBridgeCalculator';
import {
  buildFiveAxisMiterOperationFromBoundary,
  type FiveAxisCncOperationContract,
} from '../extensions/manufacturing/fiveAxisNcContract';
import type { ToleranceClass } from '../extensions/manufacturing/jointNcGenerator';
import { UnifiedDependencyGraph, type DagNode } from './state/dependencyGraph';

/**
 * Asociativní modelovací historie navržená přímo pro profily Cortizo.
 * Každá parametrická úprava (rozměr profilu, teplota, tloušťka laku, úhel pokosu)
 * automaticky přepočítá `ProfileBoundary`, tepelný most i dráhy 5-osých NC operací
 * bez nutnosti ručního přegenerování, včetně podpory Undo / Redo.
 */

export type CortizoHistoryFeatureKind =
  | 'profile_resize'
  | 'temp_shift'
  | 'coating_change'
  | 'miter_angle_change';

export interface CortizoHistoryStateParams {
  readonly lengthMm: number;
  readonly exteriorTempC: number;
  readonly interiorTempC: number;
  readonly coatingThicknessUm: number;
  readonly miterAngleDeg: number;
  readonly toleranceClass: ToleranceClass;
  readonly designLoadN: number;
}

export interface CortizoHistoryFeatureEntry {
  readonly entryId: string;
  readonly kind: CortizoHistoryFeatureKind;
  readonly label_cs: string;
  readonly timestampIso: string;
  readonly params: CortizoHistoryStateParams;
}

export interface CortizoAssociativeHistorySnapshot {
  readonly activeIndex: number;
  readonly activeEntry: CortizoHistoryFeatureEntry;
  readonly boundary: ProfileBoundary;
  readonly thermalBridge: ThermalBridgeCalculationResult;
  readonly ncOperation: FiveAxisCncOperationContract;
  readonly graph: UnifiedDependencyGraph;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export class CortizoAssociativeHistory {
  private readonly parser = new CortizoProfileBoundaryParser();
  private readonly thermalCalc = new CortizoThermalBridgeCalculator(this.parser);
  private readonly profile: ProfileRecord;
  private readonly jointId: string;
  private readonly timeline: CortizoHistoryFeatureEntry[] = [];
  private activeIndex = -1;
  private lastSnapshot: CortizoAssociativeHistorySnapshot | null = null;

  constructor(input: {
    readonly profile: ProfileRecord;
    readonly jointId: string;
    readonly initialParams: CortizoHistoryStateParams;
  }) {
    this.profile = input.profile;
    this.jointId = input.jointId;
    this.pushEntry('profile_resize', 'Výchozí parametrický stav profilu', {
      ...input.initialParams,
    });
  }

  /**
   * Přidá novou parametrickou změnu do historie a okamžitě přepočítá
   * geometrii (`ProfileBoundary`), tepelný most i 5-osou NC dráhu nástroje.
   */
  applyFeature(
    kind: CortizoHistoryFeatureKind,
    label_cs: string,
    patch: Partial<CortizoHistoryStateParams>,
  ): CortizoAssociativeHistorySnapshot {
    const current = this.timeline[this.activeIndex]!.params;
    const nextParams: CortizoHistoryStateParams = {
      ...current,
      ...patch,
    };
    // Odstraní budoucí větve po undo (lineární CAD historie)
    if (this.activeIndex < this.timeline.length - 1) {
      this.timeline.splice(this.activeIndex + 1);
    }
    return this.pushEntry(kind, label_cs, nextParams);
  }

  undo(): CortizoAssociativeHistorySnapshot {
    if (this.activeIndex <= 0) {
      return this.getSnapshot();
    }
    this.activeIndex -= 1;
    this.lastSnapshot = this.evaluateEntry(this.timeline[this.activeIndex]!);
    return this.lastSnapshot;
  }

  redo(): CortizoAssociativeHistorySnapshot {
    if (this.activeIndex >= this.timeline.length - 1) {
      return this.getSnapshot();
    }
    this.activeIndex += 1;
    this.lastSnapshot = this.evaluateEntry(this.timeline[this.activeIndex]!);
    return this.lastSnapshot;
  }

  getTimeline(): readonly CortizoHistoryFeatureEntry[] {
    return [...this.timeline];
  }

  getSnapshot(): CortizoAssociativeHistorySnapshot {
    if (!this.lastSnapshot) {
      this.lastSnapshot = this.evaluateEntry(this.timeline[this.activeIndex]!);
    }
    return this.lastSnapshot;
  }

  private pushEntry(
    kind: CortizoHistoryFeatureKind,
    label_cs: string,
    params: CortizoHistoryStateParams,
  ): CortizoAssociativeHistorySnapshot {
    const entry: CortizoHistoryFeatureEntry = {
      entryId: `HIST-${String(this.timeline.length + 1).padStart(3, '0')}`,
      kind,
      label_cs,
      timestampIso: new Date().toISOString(),
      params,
    };
    this.timeline.push(entry);
    this.activeIndex = this.timeline.length - 1;
    this.lastSnapshot = this.evaluateEntry(entry);
    return this.lastSnapshot;
  }

  private evaluateEntry(
    entry: CortizoHistoryFeatureEntry,
  ): CortizoAssociativeHistorySnapshot {
    const section = this.parser.loadGeometricSection(this.profile);
    const thermalBridge = this.thermalCalc.evaluate({
      profile: section.validated,
      boundary: section.boundary,
      lengthMm: entry.params.lengthMm,
      exteriorTempC: entry.params.exteriorTempC,
      interiorTempC: entry.params.interiorTempC,
      designLoadN: entry.params.designLoadN,
    });

    const ncOperation = buildFiveAxisMiterOperationFromBoundary({
      operationId: `op:${this.jointId}:${entry.entryId}`,
      jointId: this.jointId,
      kind: Math.abs(entry.params.miterAngleDeg - 45) < 0.01 ? 'miter_45' : 'custom_miter',
      boundary: section.boundary,
      isotherms: thermalBridge.isotherms,
      miterAngleDeg: entry.params.miterAngleDeg,
      originMm: [0, 0, 0],
      coatingThicknessUm: entry.params.coatingThicknessUm,
      toleranceClass: entry.params.toleranceClass,
    });

    const profileNodeId = `profile:${section.validated.code}`;
    const boundaryNodeId = `boundary:${section.validated.code}`;
    const thermalSpec = this.thermalCalc.toDagNodeSpec(thermalBridge, [
      profileNodeId,
      boundaryNodeId,
    ]);

    const nodes: DagNode[] = [
      {
        id: profileNodeId,
        kind: 'source',
        label: `Cortizo profil ${section.validated.code}`,
        dependsOn: [],
        payload: {
          code: section.validated.code,
          system: section.validated.system,
          lengthMm: entry.params.lengthMm,
          weightGPerM: section.validated.weightGPerM,
          verifiedFromCatalog: section.validated.verifiedFromCatalog,
        },
        approximate: section.validated.approximate,
        provenance: { sourceName: `cortizo:${section.validated.code}` },
      },
      {
        id: boundaryNodeId,
        kind: 'feature',
        label: `ProfileBoundary ${section.validated.code}`,
        dependsOn: [profileNodeId],
        payload: {
          widthMm: section.boundary.widthMm,
          heightMm: section.boundary.heightMm,
          ptmMm: section.boundary.ptmMm,
          hasThermalBreak: section.boundary.hasThermalBreak,
        },
        approximate: section.boundary.approximate,
        provenance: { engineVersion: 'profile-boundary-1.0' },
      },
      {
        ...thermalSpec,
        provenance: { engineVersion: 'thermal-bridge-1.0' },
      },
      {
        id: `cam_5axis:${this.jointId}`,
        kind: 'result',
        label: `5-osá CAM dráha ${this.jointId}`,
        dependsOn: [boundaryNodeId, thermalSpec.id],
        payload: {
          operationId: ncOperation.operationId,
          miterAngleDeg: ncOperation.miterAngleDeg,
          miterOffsetMm: ncOperation.miterOffsetMm,
          compensatedOffsetMm: ncOperation.compensatedOffsetMm,
          gcode: ncOperation.gcode,
        },
        approximate: !ncOperation.verifiedFromCatalog,
        provenance: { engineVersion: 'nc5axis-history-1.0' },
      },
    ];

    const graph = new UnifiedDependencyGraph(nodes, entry.label_cs);

    return {
      activeIndex: this.activeIndex,
      activeEntry: entry,
      boundary: section.boundary,
      thermalBridge,
      ncOperation,
      graph,
      canUndo: this.activeIndex > 0,
      canRedo: this.activeIndex < this.timeline.length - 1,
    };
  }
}
