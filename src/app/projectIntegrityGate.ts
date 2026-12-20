import type { AssemblyDocument } from '../extensions/assembly/schema';
import type { PostProcessResult } from '../extensions/cam';
import {
  DEFAULT_HARDWARE_DEDUCTIONS,
  type JointToolpathPlan,
  type MachinedPieceRecord,
  type MiterJointPlanResult,
} from '../extensions/manufacturing';
import { assertAcyclicGraph, type DagNode, type DerivedNodeStatus } from './state/dependencyGraph';
import type { CamInputValues, WindowDimensionsInput } from './workspaceSchemas';

/**
 * Systém pro kontrolu integrity celého projektu a předprodukční validační průchod
 * (Release Gate) před schválením verze. Validuje relace mezi:
 *  - databází kování,
 *  - uzly grafu závislostí a sestavou,
 *  - NC výstupy a kompatibilitou procesních parametrů,
 *  - telemetrií a optickou kontrolou obrobených kusů.
 */

export type IntegrityDomain =
  | 'hardware_db'
  | 'dependency_graph'
  | 'assembly_joints'
  | 'nc_output'
  | 'process_params'
  | 'telemetry';

export interface ProjectIntegrityIssue {
  readonly id: string;
  readonly domain: IntegrityDomain;
  readonly severity: 'error' | 'warning';
  readonly code: string;
  readonly message_cs: string;
  readonly entityId?: string;
}

export interface ProjectIntegrityGateInput {
  readonly projectId: string;
  readonly revisionHash: string;
  readonly windowDims?: WindowDimensionsInput;
  readonly camParams?: CamInputValues;
  readonly assembly?: AssemblyDocument;
  readonly jointPlan?: MiterJointPlanResult;
  readonly toolpathPlan?: JointToolpathPlan;
  readonly postResult?: PostProcessResult | null;
  readonly graphNodes?: Readonly<Record<string, DagNode>>;
  readonly graphStatuses?: Readonly<Record<string, DerivedNodeStatus>>;
  readonly knownHardwareIds?: ReadonlySet<string>;
  readonly telemetryRecords?: readonly MachinedPieceRecord[];
  readonly machineMaxFeedMmMin?: number;
  readonly machineMaxSpindleRpm?: number;
  readonly containsApproximate?: boolean;
}

export interface ProjectIntegrityGateReport {
  readonly projectId: string;
  readonly revisionHash: string;
  readonly checkedAtIso: string;
  readonly approved: boolean;
  readonly blockingIssues: readonly ProjectIntegrityIssue[];
  readonly warnings: readonly ProjectIntegrityIssue[];
  readonly summary: {
    readonly totalChecks: number;
    readonly errorCount: number;
    readonly warningCount: number;
    readonly linkedComponentCount: number;
    readonly linkedNcOpCount: number;
    readonly telemetryScrapCount: number;
    readonly telemetryReworkCount: number;
  };
}

/**
 * Spustí úplný validační průchod před schválením verze projektu.
 */
export function runVersionApprovalGate(
  input: ProjectIntegrityGateInput,
): ProjectIntegrityGateReport {
  const issues: ProjectIntegrityIssue[] = [];
  let totalChecks = 0;

  const allowedHardware = input.knownHardwareIds ?? new Set(Object.keys(DEFAULT_HARDWARE_DEDUCTIONS));
  const compIds = new Set(input.assembly?.components.map((c) => c.id) ?? []);
  const jointNodeIds = new Set(input.jointPlan?.joints.map((j) => j.nodeId) ?? []);

  // 1. Validace grafu závislostí (cykly, visící reference, zastaralé výsledky)
  if (input.graphNodes) {
    totalChecks += 1;
    try {
      assertAcyclicGraph(input.graphNodes);
    } catch (err) {
      issues.push({
        id: 'dag_cycle_or_ref',
        domain: 'dependency_graph',
        severity: 'error',
        code: 'E_DAG_INTEGRITY',
        message_cs: err instanceof Error ? err.message : String(err),
      });
    }

    if (input.graphStatuses) {
      for (const [nodeId, status] of Object.entries(input.graphStatuses)) {
        totalChecks += 1;
        if (status === 'error') {
          issues.push({
            id: `dag_err_${nodeId}`,
            domain: 'dependency_graph',
            severity: 'error',
            code: 'E_DAG_NODE_ERROR',
            entityId: nodeId,
            message_cs: `Uzel grafu "${nodeId}" je v chybovém stavu — nelze schválit verzi.`,
          });
        } else if (status === 'stale') {
          issues.push({
            id: `dag_stale_${nodeId}`,
            domain: 'dependency_graph',
            severity: 'error',
            code: 'E_DAG_NODE_STALE',
            entityId: nodeId,
            message_cs: `Uzel grafu "${nodeId}" je zastaralý (stale) a vyžaduje přepočet před schválením.`,
          });
        }
      }
    }
  }

  // 2. Validace vazeb mezi databází kování a uzly spojů
  if (input.jointPlan) {
    for (const joint of input.jointPlan.joints) {
      totalChecks += 1;
      if (!allowedHardware.has(joint.hardwareKind)) {
        issues.push({
          id: `hw_missing_${joint.nodeId}`,
          domain: 'hardware_db',
          severity: 'error',
          code: 'E_UNKNOWN_HARDWARE',
          entityId: joint.nodeId,
          message_cs: `Uzel spoje "${joint.nodeId}" odkazuje na neznámý typ kování "${joint.hardwareKind}" mimo databázi.`,
        });
      }

      if (compIds.size > 0) {
        if (!compIds.has(joint.componentAId) || !compIds.has(joint.componentBId)) {
          issues.push({
            id: `joint_orphan_${joint.nodeId}`,
            domain: 'assembly_joints',
            severity: 'error',
            code: 'E_JOINT_BROKEN_LINK',
            entityId: joint.nodeId,
            message_cs: `Spoj "${joint.nodeId}" odkazuje na neexistující komponentu sestavy.`,
          });
        }
      }

      if (!joint.geometry.valid) {
        issues.push({
          id: `joint_geom_${joint.nodeId}`,
          domain: 'assembly_joints',
          severity: 'error',
          code: 'E_JOINT_INVALID_GEOMETRY',
          entityId: joint.nodeId,
          message_cs: `Geometrie spoje "${joint.nodeId}" není validní: ${joint.geometry.error ?? 'neznámá chyba'}.`,
        });
      }
    }
  }

  // 3. Validace NC výstupů proti komponentám, uzlům a limitům stroje
  let linkedNcOpCount = 0;
  if (input.toolpathPlan) {
    const maxFeed = input.machineMaxFeedMmMin ?? 15000;
    for (const op of input.toolpathPlan.operations) {
      totalChecks += 1;
      linkedNcOpCount += 1;
      if (compIds.size > 0 && !compIds.has(op.componentId)) {
        issues.push({
          id: `nc_orphan_comp_${op.opId}`,
          domain: 'nc_output',
          severity: 'error',
          code: 'E_NC_ORPHAN_COMPONENT',
          entityId: op.opId,
          message_cs: `NC operace "${op.opId}" odkazuje na neexistující komponentu "${op.componentId}".`,
        });
      }
      if (jointNodeIds.size > 0 && !jointNodeIds.has(op.nodeId)) {
        issues.push({
          id: `nc_orphan_node_${op.opId}`,
          domain: 'nc_output',
          severity: 'error',
          code: 'E_NC_ORPHAN_NODE',
          entityId: op.opId,
          message_cs: `NC operace "${op.opId}" odkazuje na neexistující uzel spoje "${op.nodeId}".`,
        });
      }
      for (const mv of op.moves) {
        if (mv.feedMmMin !== undefined && mv.feedMmMin > maxFeed) {
          issues.push({
            id: `nc_feed_${op.opId}`,
            domain: 'process_params',
            severity: 'error',
            code: 'E_NC_FEED_INCOMPATIBLE',
            entityId: op.opId,
            message_cs: `Posuv ${mv.feedMmMin} mm/min u NC operace "${op.opId}" překračuje limit stroje (${maxFeed} mm/min).`,
          });
          break;
        }
      }
    }
  }

  // 4. Kontrola kompatibility procesních parametrů CAM vs rozměry okna/profilu
  if (input.camParams) {
    const p = input.camParams;
    const maxFeed = input.machineMaxFeedMmMin ?? 15000;
    const maxRpm = input.machineMaxSpindleRpm ?? 30000;
    totalChecks += 3;

    if (p.safeZMm <= p.topZMm) {
      issues.push({
        id: 'proc_safe_z',
        domain: 'process_params',
        severity: 'error',
        code: 'E_SAFE_Z_UNSAFE',
        message_cs: `Bezpečná výška Z (${p.safeZMm} mm) musí být nad povrchem obrobku (${p.topZMm} mm).`,
      });
    }
    if (p.plungeFeedMmMin > p.cutFeedMmMin) {
      issues.push({
        id: 'proc_plunge_feed',
        domain: 'process_params',
        severity: 'error',
        code: 'E_PLUNGE_EXCEEDS_CUT',
        message_cs: `Přísuv v ose Z (${p.plungeFeedMmMin} mm/min) nesmí být vyšší než pracovní posuv (${p.cutFeedMmMin} mm/min).`,
      });
    }
    if (p.cutFeedMmMin > maxFeed) {
      issues.push({
        id: 'proc_cut_feed_limit',
        domain: 'process_params',
        severity: 'error',
        code: 'E_CUT_FEED_LIMIT',
        message_cs: `Pracovní posuv (${p.cutFeedMmMin} mm/min) překračuje limit stroje (${maxFeed} mm/min).`,
      });
    }
    if (p.spindleRpm > maxRpm) {
      issues.push({
        id: 'proc_rpm_limit',
        domain: 'process_params',
        severity: 'error',
        code: 'E_SPINDLE_RPM_LIMIT',
        message_cs: `Otáčky vřetena (${p.spindleRpm} ot/min) překračují limit stroje (${maxRpm} ot/min).`,
      });
    }
    if (p.stepDownMm > p.targetDepthMm) {
      issues.push({
        id: 'proc_step_down',
        domain: 'process_params',
        severity: 'warning',
        code: 'W_STEP_DOWN_GT_DEPTH',
        message_cs: `Hloubkový krok Z (${p.stepDownMm} mm) přesahuje cílovou hloubku (${p.targetDepthMm} mm).`,
      });
    }
    if (input.assembly) {
      const minSection = Math.min(...input.assembly.components.map((c) => c.sectionHeightMm));
      if (p.toolDiameterMm > minSection * 0.8) {
        issues.push({
          id: 'proc_tool_vs_section',
          domain: 'process_params',
          severity: 'warning',
          code: 'W_TOOL_LARGE_FOR_SECTION',
          message_cs: `Průměr nástroje (${p.toolDiameterMm} mm) je příliš velký vůči výšce profilu (${minSection} mm).`,
        });
      }
    }
  }

  // 5. Kontrola telemetrie a optické kontroly obrobených kusů
  let telemetryScrapCount = 0;
  let telemetryReworkCount = 0;
  if (input.telemetryRecords) {
    for (const rec of input.telemetryRecords) {
      totalChecks += 1;
      if (compIds.size > 0 && !compIds.has(rec.componentId)) {
        issues.push({
          id: `tel_orphan_${rec.serialId}`,
          domain: 'telemetry',
          severity: 'error',
          code: 'E_TELEMETRY_ORPHAN_PIECE',
          entityId: rec.serialId,
          message_cs: `Telemetrický záznam kusu "${rec.serialId}" odkazuje na neexistující komponentu "${rec.componentId}".`,
        });
      }
      if (rec.verdict === 'scrap') {
        telemetryScrapCount += 1;
        issues.push({
          id: `tel_scrap_${rec.serialId}`,
          domain: 'telemetry',
          severity: 'error',
          code: 'E_PIECE_SCRAP',
          entityId: rec.serialId,
          message_cs: `Obrobený kus "${rec.serialId}" byl optickou kontrolou vyhodnocen jako zmetek (SCRAP).`,
        });
      } else if (rec.verdict === 'rework') {
        telemetryReworkCount += 1;
        issues.push({
          id: `tel_rework_${rec.serialId}`,
          domain: 'telemetry',
          severity: 'warning',
          code: 'W_PIECE_REWORK',
          entityId: rec.serialId,
          message_cs: `Obrobený kus "${rec.serialId}" vyžaduje opravu (REWORK) před uvolněním do montáže.`,
        });
      }
    }
  }

  if (input.containsApproximate) {
    issues.push({
      id: 'warn_approximate_profile',
      domain: 'assembly_joints',
      severity: 'warning',
      code: 'W_APPROXIMATE_GEOMETRY',
      message_cs: 'Sestava používá náhradní průřezy bez ověřených DXF kontur dodavatele — před výrobou ověřte rozměry.',
    });
  }

  if (input.postResult === null && input.toolpathPlan) {
    issues.push({
      id: 'warn_no_post',
      domain: 'nc_output',
      severity: 'warning',
      code: 'W_MISSING_GCODE',
      message_cs: 'Dráha nástroje existuje, ale G-kód ještě nebyl vygenerován postprocesorem.',
    });
  }

  const blockingIssues = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  return {
    projectId: input.projectId,
    revisionHash: input.revisionHash,
    checkedAtIso: new Date().toISOString(),
    approved: blockingIssues.length === 0,
    blockingIssues,
    warnings,
    summary: {
      totalChecks,
      errorCount: blockingIssues.length,
      warningCount: warnings.length,
      linkedComponentCount: compIds.size,
      linkedNcOpCount,
      telemetryScrapCount,
      telemetryReworkCount,
    },
  };
}
