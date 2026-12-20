import {
  CortizoProfileBoundaryParser,
  type ProfileBoundaryDagPayload,
} from '../data/cortizo/profileBoundaryParser';
import type { ProfileRecord } from '../data/cortizo/schema';
import type { Mat4 } from '../extensions/assembly/kinematics';
import type { AssemblyDocument } from '../extensions/assembly/schema';
import { AssemblySceneGraph } from '../extensions/assembly/sceneGraphManager';
import {
  buildFiveAxisMiterOperationFromBoundary,
  type FiveAxisCncOperationContract,
} from '../extensions/manufacturing/fiveAxisNcContract';
import {
  FLOATS_PER_PROFILE_INSTANCE,
  WebGpuInstancedProfilePipeline,
  type InstancedRenderBackendMode,
  type WebGpuPipelineStats,
} from '../render/webgpuInstancedProfiles';
import { syncSceneGraphToWebGpuPipeline } from './sceneGraphWebGpuBridge';
import { UnifiedDependencyGraph, type DagNode } from './state/dependencyGraph';

/**
 * End-to-end propojení parseru geometrických řezů Cortizo, izotermických
 * bodů tepelných mostů, kontraktů pro 5-osé CNC operace a WebGPU instanční
 * renderovací pipeline (`WebGpuInstancedProfilePipeline`).
 */

export interface IsothermLinkedGraphResult {
  readonly graph: UnifiedDependencyGraph;
  readonly boundaryPayloads: readonly ProfileBoundaryDagPayload[];
  readonly ncOperations: readonly FiveAxisCncOperationContract[];
  readonly parserWarnings_cs: readonly string[];
}

export interface WebGpuAssemblyVerificationReport {
  readonly backendMode: InstancedRenderBackendMode;
  readonly stats: WebGpuPipelineStats;
  readonly buffersValid: boolean;
  readonly bufferValidationErrors: readonly string[];
  readonly renderedComponentCount: number;
  readonly profileBatchCount: number;
  readonly totalFloatsVerified: number;
  readonly notice_cs: string;
}

function translationMatrix(x: number, y: number, z: number): Mat4 {
  return [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
}

/**
 * Načte geometrické řezy přes `CortizoProfileBoundaryParser`, promítne
 * izotermické body tepelných mostů do uzlů DAG grafu a napojí na ně
 * kontrakty pro 5-osé miter CNC operace.
 */
export function buildIsothermAndFiveAxisGraph(input: {
  readonly profiles: readonly ProfileRecord[];
  readonly assembly: AssemblyDocument;
  readonly exteriorTempC: number;
  readonly interiorTempC?: number;
  readonly coatingThicknessUm?: number;
}): IsothermLinkedGraphResult {
  const parser = new CortizoProfileBoundaryParser();
  const boundaryPayloads: ProfileBoundaryDagPayload[] = [];
  const boundaryByCode = new Map<string, ProfileBoundaryDagPayload>();
  const parserWarnings: string[] = [];
  const nodes: DagNode[] = [];

  for (const profile of input.profiles) {
    const section = parser.loadGeometricSection(profile);
    parserWarnings.push(...section.warnings_cs);
    const payload = parser.mapToBoundaryPayload(
      section,
      input.exteriorTempC,
      input.interiorTempC ?? 21,
    );
    boundaryPayloads.push(payload);
    boundaryByCode.set(payload.profileCode, payload);

    const profileNodeId = `profile:${payload.profileCode}`;
    const boundaryNodeId = `boundary:${payload.profileCode}`;
    const isothermNodeId = `isotherm:${payload.profileCode}`;

    nodes.push({
      id: profileNodeId,
      kind: 'source',
      label: `Profil ${payload.profileCode}`,
      dependsOn: [],
      payload: {
        code: payload.profileCode,
        system: payload.boundary.system,
        depthMm: payload.boundary.depthMm,
        verifiedFromCatalog: payload.boundary.verifiedFromCatalog,
      },
      approximate: payload.boundary.approximate,
      provenance: { sourceName: `cortizo:${payload.profileCode}:${payload.boundary.sourceKind}` },
    });

    nodes.push({
      id: boundaryNodeId,
      kind: 'feature',
      label: `Geometrický řez ${payload.profileCode}`,
      dependsOn: [profileNodeId],
      payload: {
        widthMm: payload.boundary.widthMm,
        heightMm: payload.boundary.heightMm,
        vertexCount: payload.boundary.outerVertices.length,
        hasThermalBreak: payload.boundary.hasThermalBreak,
        thermalBreakStartMm: payload.boundary.thermalBreakStartMm,
        thermalBreakEndMm: payload.boundary.thermalBreakEndMm,
      },
      approximate: payload.boundary.approximate,
      provenance: { engineVersion: 'profile-boundary-1.0' },
    });

    nodes.push({
      id: isothermNodeId,
      kind: 'result',
      label: `Izotermické body ${payload.profileCode}`,
      dependsOn: [boundaryNodeId],
      payload: {
        exteriorTempC: payload.exteriorTempC,
        interiorTempC: payload.interiorTempC,
        isothermMinTempC: payload.isothermMinTempC,
        isothermMaxTempC: payload.isothermMaxTempC,
        thermalBridgeRisk: payload.thermalBridgeRisk,
        points: payload.isotherms,
      },
      approximate: payload.boundary.approximate,
      provenance: { engineVersion: 'isotherm-1.0' },
    });
  }

  const fallbackPayload = boundaryPayloads[0];
  if (!fallbackPayload) {
    throw new Error('Nelze vytvořit graf izotermických bodů bez alespoň jednoho profilu.');
  }

  const ncOperations: FiveAxisCncOperationContract[] = [];
  for (const constraint of input.assembly.constraints) {
    if (constraint.kind !== 'miter' && constraint.kind !== 'tee') {
      continue;
    }
    const comp = input.assembly.components.find((c) => c.id === constraint.entityA.componentId);
    const bp = (comp ? boundaryByCode.get(comp.profileCode) : undefined) ?? fallbackPayload;
    const op = buildFiveAxisMiterOperationFromBoundary({
      operationId: `op:${constraint.id}`,
      jointId: constraint.id,
      kind: constraint.kind === 'tee' ? 'tee_coped' : 'miter_45',
      boundary: bp.boundary,
      isotherms: bp.isotherms,
      miterAngleDeg: constraint.kind === 'tee' ? 90 : 45,
      originMm: comp?.transform.position ?? [0, 0, 0],
      coatingThicknessUm: input.coatingThicknessUm ?? 80,
    });
    ncOperations.push(op);

    nodes.push({
      id: `nc5axis:${constraint.id}`,
      kind: 'result',
      label: `5-osá operace ${constraint.id}`,
      dependsOn: [
        `boundary:${bp.profileCode}`,
        `isotherm:${bp.profileCode}`,
      ],
      payload: {
        operationId: op.operationId,
        profileCode: op.profileCode,
        miterAngleDeg: op.miterAngleDeg,
        miterOffsetMm: op.miterOffsetMm,
        compensatedOffsetMm: op.compensatedOffsetMm,
        thermalBreakCenterMm: op.thermalBreakCenterMm,
        respectsThermalBreakClearance: op.respectsThermalBreakClearance,
        trajectorySteps: op.trajectory.length,
        gcode: op.gcode,
      },
      approximate: !op.verifiedFromCatalog,
      provenance: { engineVersion: 'nc5axis-boundary-1.0' },
    });
  }

  const graph = new UnifiedDependencyGraph(
    nodes,
    'Izotermická a 5-osá asociativní síť Cortizo',
  );

  return {
    graph,
    boundaryPayloads,
    ncOperations,
    parserWarnings_cs: parserWarnings,
  };
}

/**
 * Sestaví scénový graf sestavy, inicializuje WebGPU instanční pipeline
 * (nebo korektní fallback v prostředí bez WebGPU adaptéru) a ověří
 * integritu zabalených GPU bufferů.
 */
export async function verifyAssociativeAssemblyInWebGpu(input: {
  readonly assembly: AssemblyDocument;
  readonly selectedIds?: ReadonlySet<string>;
  readonly preferThreeFallback?: boolean;
}): Promise<WebGpuAssemblyVerificationReport> {
  const sceneGraph = new AssemblySceneGraph();
  sceneGraph.setRoot('assembly-root', input.assembly.name);

  for (const comp of input.assembly.components) {
    const [x, y, z] = comp.transform.position;
    sceneGraph.addNode(comp.id, comp.name, 'assembly-root', translationMatrix(x, y, z));
  }

  const pipeline = new WebGpuInstancedProfilePipeline();
  const backendMode = await pipeline.initialize({
    preferThreeFallback: input.preferThreeFallback,
  });

  const stats = syncSceneGraphToWebGpuPipeline(
    sceneGraph,
    input.assembly,
    pipeline,
    input.selectedIds ?? new Set(),
  );

  const errors: string[] = [];
  let totalFloatsVerified = 0;

  for (const batch of stats.batches) {
    const buf = pipeline.getPackedBuffer(batch.profileCode);
    if (!buf) {
      errors.push(`Chybí zabalený buffer pro profil "${batch.profileCode}".`);
      continue;
    }
    const expectedLength = batch.instanceCount * FLOATS_PER_PROFILE_INSTANCE;
    if (buf.length !== expectedLength) {
      errors.push(
        `Profil "${batch.profileCode}": očekáváno ${expectedLength} floatů, nalezeno ${buf.length}.`,
      );
      continue;
    }
    for (let i = 0; i < buf.length; i += 1) {
      const val = buf[i]!;
      if (!Number.isFinite(val)) {
        errors.push(`Profil "${batch.profileCode}": nekonečná hodnota v bufferu na indexu ${i}.`);
        break;
      }
    }
    totalFloatsVerified += buf.length;
  }

  pipeline.dispose();

  const notice_cs =
    backendMode === 'webgpu'
      ? `Nativní WebGPU pipeline aktivní — ${stats.totalInstances} instancí v ${stats.totalBatches} dávkách (${stats.drawCalls} draw callů).`
      : backendMode === 'threejs-instanced-fallback'
        ? `WebGPU adaptér není k dispozici — spuštěn Three.js InstancedMesh fallback (${stats.totalInstances} instancí).`
        : `Headless režim (bez GPU adaptéru) — ověřeno zabalení WebGPU bufferů (${stats.totalInstances} instancí, ${totalFloatsVerified} floatů).`;

  return {
    backendMode,
    stats,
    buffersValid: errors.length === 0 && stats.totalInstances === input.assembly.components.length,
    bufferValidationErrors: errors,
    renderedComponentCount: stats.totalInstances,
    profileBatchCount: stats.totalBatches,
    totalFloatsVerified,
    notice_cs,
  };
}
