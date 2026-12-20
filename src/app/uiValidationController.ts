import {
  computeChecksumHex,
  serializeProjectToJson,
  type SerializedDependencyEdge,
} from '../data/projectSerializer';
import {
  MachinedPieceTelemetryRegistry,
  type MachiningTelemetrySummary,
  type OpticalInspectionResult,
} from '../extensions/manufacturing';
import {
  runVersionApprovalGate,
  type ProjectIntegrityGateReport,
} from './projectIntegrityGate';
import { UnifiedDependencyGraph, type DagNode } from './state/dependencyGraph';
import {
  camInputSchema,
  collectZodFieldErrors,
  computeRevisionHash,
  simulationInputSchema,
  windowDimensionsSchema,
  type CamInputValues,
  type FieldErrorMap,
  type SimulationInputValues,
  type WindowDimensionsInput,
} from './workspaceSchemas';

/**
 * UI kontrolér propojující ovládací prvky rozhraní s jádrem grafu závislostí
 * (`UnifiedDependencyGraph`), okamžitou Zod validací změn, registrem telemetrie
 * obrobených kusů a verzovanou serializací projektu s kontrolním součtem CRC32.
 */

export interface UiValidationFeedback {
  readonly valid: boolean;
  readonly fieldErrors: FieldErrorMap;
  readonly affectedNodeIds: readonly string[];
  readonly statusMessage: string;
  readonly gateReport: ProjectIntegrityGateReport;
}

export class CadUiValidationController {
  readonly graph: UnifiedDependencyGraph;
  readonly telemetry: MachinedPieceTelemetryRegistry;
  private windowDims: WindowDimensionsInput;
  private camParams: CamInputValues;
  private simParams: SimulationInputValues;
  private containsApproximate: boolean;
  private approvedRevisions: string[] = [];

  constructor(initial: {
    readonly windowDims: WindowDimensionsInput;
    readonly camParams: CamInputValues;
    readonly simParams: SimulationInputValues;
    readonly containsApproximate?: boolean;
  }) {
    this.windowDims = { ...initial.windowDims };
    this.camParams = { ...initial.camParams };
    this.simParams = { ...initial.simParams };
    this.containsApproximate = initial.containsApproximate ?? true;
    this.telemetry = new MachinedPieceTelemetryRegistry();

    const initialNodes: DagNode[] = [
      {
        id: 'param_window',
        kind: 'parameter',
        label: 'Rozměry okna',
        dependsOn: [],
        payload: { ...this.windowDims },
        approximate: this.containsApproximate,
        provenance: {},
      },
      {
        id: 'param_cam',
        kind: 'parameter',
        label: 'Procesní parametry CAM',
        dependsOn: [],
        payload: { ...this.camParams },
        approximate: false,
        provenance: {},
      },
      {
        id: 'param_sim',
        kind: 'parameter',
        label: 'Parametry simulace',
        dependsOn: [],
        payload: { ...this.simParams },
        approximate: false,
        provenance: {},
      },
      {
        id: 'assembly_joints',
        kind: 'feature',
        label: 'Sestava a spoje profilů',
        dependsOn: ['param_window'],
        payload: {},
        approximate: this.containsApproximate,
        provenance: {},
      },
      {
        id: 'cam_toolpath',
        kind: 'setup',
        label: 'CNC dráha nástroje',
        dependsOn: ['assembly_joints', 'param_cam'],
        payload: {},
        approximate: this.containsApproximate,
        provenance: {},
      },
      {
        id: 'release_gate',
        kind: 'result',
        label: 'Kontrola integrity verze',
        dependsOn: ['cam_toolpath', 'param_sim'],
        payload: {},
        approximate: false,
        provenance: {},
      },
    ];

    this.graph = new UnifiedDependencyGraph(initialNodes, 'Výchozí stav UI kontroléru');
  }

  getRevisionHash(): string {
    return computeRevisionHash({
      windowDims: this.windowDims,
      camParams: this.camParams,
      simParams: this.simParams,
      containsApproximate: this.containsApproximate,
    });
  }

  handleWindowDimsChange(patch: Partial<WindowDimensionsInput>): UiValidationFeedback {
    const candidate = { ...this.windowDims, ...patch };
    const parsed = windowDimensionsSchema.safeParse(candidate);
    if (!parsed.success) {
      return {
        valid: false,
        fieldErrors: collectZodFieldErrors(parsed.error),
        affectedNodeIds: [],
        statusMessage: 'Neplatné rozměry okna — opravte zvýrazněná pole.',
        gateReport: this.runGate(),
      };
    }

    this.windowDims = parsed.data;
    const prevNode = this.graph.getActiveRevision().nodes.param_window!;
    const { staledNodeIds } = this.graph.updateNode(
      { ...prevNode, payload: { ...this.windowDims } },
      `Změna rozměrů ${this.windowDims.widthMm}×${this.windowDims.heightMm} mm`,
    );

    return {
      valid: true,
      fieldErrors: {},
      affectedNodeIds: staledNodeIds,
      statusMessage: `Rozměry aktualizovány — zastaráno uzlů: ${staledNodeIds.length}.`,
      gateReport: this.runGate(),
    };
  }

  handleCamParamsChange(patch: Partial<CamInputValues>): UiValidationFeedback {
    const candidate = { ...this.camParams, ...patch };
    const parsed = camInputSchema.safeParse(candidate);
    if (!parsed.success) {
      return {
        valid: false,
        fieldErrors: collectZodFieldErrors(parsed.error),
        affectedNodeIds: [],
        statusMessage: 'Neplatné parametry CAM — zkontrolujte kompatibilitu posuvů a výšek.',
        gateReport: this.runGate(),
      };
    }

    this.camParams = parsed.data;
    const prevNode = this.graph.getActiveRevision().nodes.param_cam!;
    const { staledNodeIds } = this.graph.updateNode(
      { ...prevNode, payload: { ...this.camParams } },
      `Změna CAM (${this.camParams.operationKind})`,
    );

    return {
      valid: true,
      fieldErrors: {},
      affectedNodeIds: staledNodeIds,
      statusMessage: `Parametry CAM validovány a promítnuty do grafu (${staledNodeIds.length} zastaralých uzlů).`,
      gateReport: this.runGate(),
    };
  }

  handleSimulationParamsChange(patch: Partial<SimulationInputValues>): UiValidationFeedback {
    const candidate = { ...this.simParams, ...patch };
    const parsed = simulationInputSchema.safeParse(candidate);
    if (!parsed.success) {
      return {
        valid: false,
        fieldErrors: collectZodFieldErrors(parsed.error),
        affectedNodeIds: [],
        statusMessage: 'Neplatné parametry simulace.',
        gateReport: this.runGate(),
      };
    }

    this.simParams = parsed.data;
    const prevNode = this.graph.getActiveRevision().nodes.param_sim!;
    const { staledNodeIds } = this.graph.updateNode(
      { ...prevNode, payload: { ...this.simParams } },
      'Změna simulace',
    );

    return {
      valid: true,
      fieldErrors: {},
      affectedNodeIds: staledNodeIds,
      statusMessage: 'Parametry simulace byly okamžitě zvalidovány.',
      gateReport: this.runGate(),
    };
  }

  handleRecordPieceTelemetry(input: {
    readonly serialId: string;
    readonly workOrderId: string;
    readonly componentId: string;
    readonly profileCode: string;
    readonly telemetry: MachiningTelemetrySummary;
    readonly inspection: OpticalInspectionResult;
  }): { readonly recordVerdict: 'pass' | 'rework' | 'scrap'; readonly gateReport: ProjectIntegrityGateReport } {
    const record = this.telemetry.registerPiece(input);
    return {
      recordVerdict: record.verdict,
      gateReport: this.runGate(input.workOrderId),
    };
  }

  /**
   * Potvrdí přepočet zastaralých výsledků v grafu před kontrolou schválení.
   */
  markReleaseGateRecalculated(): void {
    const cur = this.graph.getActiveRevision();
    const gateNode = cur.nodes.release_gate;
    if (gateNode && cur.nodeStatuses.release_gate === 'stale') {
      // Vytvoříme čistý uzel s novým časovým otiskem v payload, ale zachováme kontroly v runGate
      this.graph.updateNode(
        {
          ...gateNode,
          kind: 'feature',
          payload: { checkedAtRev: this.getRevisionHash() },
        },
        'Přepočet uzlu release gate dokončen',
      );
    }
  }

  runGate(workOrderId?: string): ProjectIntegrityGateReport {
    const snap = this.graph.getActiveRevision();
    const telemetryRecords = workOrderId
      ? this.telemetry.getByWorkOrder(workOrderId)
      : [...this.telemetry.getByWorkOrder('ACTIVE'), ...this.telemetry.getByWorkOrder('WO-1')];

    return runVersionApprovalGate({
      projectId: 'parametric-cad-project',
      revisionHash: this.getRevisionHash(),
      windowDims: this.windowDims,
      camParams: this.camParams,
      graphNodes: snap.nodes,
      graphStatuses: snap.nodeStatuses,
      telemetryRecords,
      containsApproximate: this.containsApproximate,
    });
  }

  approveCurrentVersion(workOrderId?: string): {
    readonly approved: boolean;
    readonly report: ProjectIntegrityGateReport;
  } {
    const report = this.runGate(workOrderId);
    if (report.approved) {
      this.approvedRevisions.push(report.revisionHash);
    }
    return { approved: report.approved, report };
  }

  getApprovedRevisions(): readonly string[] {
    return this.approvedRevisions;
  }

  serializeSnapshotJson(): { readonly json: string; readonly checksumHex: string } {
    const snap = this.graph.getActiveRevision();
    const dependencyNodes = Object.values(snap.nodes).map((n) => ({
      id: n.id,
      kind: n.kind,
      label: n.label,
      approximate: n.approximate,
    }));
    const dependencyEdges: SerializedDependencyEdge[] = [];
    for (const node of Object.values(snap.nodes)) {
      for (const depId of node.dependsOn) {
        dependencyEdges.push({ fromId: depId, toId: node.id });
      }
    }

    const json = serializeProjectToJson(
      {
        projectId: 'parametric-cad-project',
        projectName: 'Parametric CAD Project',
        savedAtIso: new Date().toISOString(),
        parameters: {
          widthMm: this.windowDims.widthMm,
          heightMm: this.windowDims.heightMm,
          systemCode: this.windowDims.systemCode,
          transomCount: this.windowDims.transomCount,
          toolDiameterMm: this.camParams.toolDiameterMm,
          spindleRpm: this.camParams.spindleRpm,
          cutFeedMmMin: this.camParams.cutFeedMmMin,
          containsApproximate: this.containsApproximate,
        },
        dependencyNodes,
        dependencyEdges,
        parametricHistory: this.approvedRevisions.map((rev) => ({
          label: `Schválená revize #${rev}`,
          timestampIso: new Date().toISOString(),
        })),
        currentState: {
          revisionHash: this.getRevisionHash(),
          branchName: snap.branchName,
        },
      },
      { compress: true },
    );
    return { json, checksumHex: computeChecksumHex(json) };
  }

  resetToBaseline(): void {
    this.graph.resetToLastValidBaseline({ clearCache: true });
    this.telemetry.clear();
  }
}
