import {
  generateContourToolpath,
  generateDrillToolpath,
  generatePocketToolpath,
  postProcessToGcode,
  verifyGcodeRoundTrip,
  type GcodeRoundTripReport,
  type MachineProfile,
  type PostProcessResult,
  type ToolpathPlan,
  type UserCuttingParams,
} from '../cam';
import {
  runProfilePhysicsFem,
  type ProfileFemAnalysisInput,
  type ProfileFemAnalysisResult,
} from '../manufacturing/profilePhysicsFem';
import {
  analyticalBeamPreviewEngine,
  type AnalyticalBeamInput,
  type AnalyticalBeamResult,
} from '../simulation/analyticalBeam';
import type { EngineJobInput } from './engineCore';

/**
 * Protokol zpráv a izolované exekuční jádro pro spouštění MKP simulací
 * a 5osého/2.5D CAM generování ve vyhrazeném Web Worker vlákně.
 */

export type ComputeWorkerTaskKind =
  | 'mkp-beam-preview'
  | 'mkp-profile-fem'
  | 'cam-toolpath-post';

export interface MkpBeamPreviewWorkerPayload {
  readonly kind: 'mkp-beam-preview';
  readonly jobInput: EngineJobInput<AnalyticalBeamInput>;
}

export interface MkpProfileFemWorkerPayload {
  readonly kind: 'mkp-profile-fem';
  readonly femInput: ProfileFemAnalysisInput;
}

export interface CamToolpathPostWorkerPayload {
  readonly kind: 'cam-toolpath-post';
  readonly operationKind: 'contour' | 'pocket' | 'drill';
  readonly name: string;
  readonly boundary: readonly (readonly [number, number])[];
  readonly holes?: readonly (readonly [number, number])[];
  readonly stepOverRatio: number;
  readonly compensation: 'outside' | 'inside' | 'center';
  readonly params: UserCuttingParams;
  readonly machine: MachineProfile;
}

export type ComputeWorkerTaskPayload =
  | MkpBeamPreviewWorkerPayload
  | MkpProfileFemWorkerPayload
  | CamToolpathPostWorkerPayload;

export interface ComputeWorkerRequest {
  readonly taskId: string;
  readonly workerSlot: number;
  readonly sequence: number;
  readonly payload: ComputeWorkerTaskPayload;
}

export interface CamToolpathPostWorkerOutput {
  readonly toolpathPlan: ToolpathPlan;
  readonly postResult: PostProcessResult;
  readonly roundTrip: GcodeRoundTripReport;
}

export type ComputeWorkerResultData =
  | { readonly kind: 'mkp-beam-preview'; readonly result: AnalyticalBeamResult }
  | { readonly kind: 'mkp-profile-fem'; readonly result: ProfileFemAnalysisResult }
  | { readonly kind: 'cam-toolpath-post'; readonly result: CamToolpathPostWorkerOutput };

export interface ComputeWorkerResponse {
  readonly taskId: string;
  readonly ok: boolean;
  readonly workerSlot: number;
  readonly durationMs: number;
  readonly executedInWorkerThread: boolean;
  readonly data?: ComputeWorkerResultData;
  readonly error?: string;
}

/**
 * Získá Transferable buffery z výsledku MKP pro zero-copy přenos z Web Workeru.
 */
export function collectComputeTransferables(data?: ComputeWorkerResultData): Transferable[] {
  if (!data || data.kind !== 'mkp-beam-preview') {
    return [];
  }
  const ov = data.result.overlay;
  const buffers = new Set<ArrayBuffer>();
  if (ov.positions?.buffer instanceof ArrayBuffer) buffers.add(ov.positions.buffer);
  if (ov.indices?.buffer instanceof ArrayBuffer) buffers.add(ov.indices.buffer);
  if (ov.displacementVectorsMm?.buffer instanceof ArrayBuffer) {
    buffers.add(ov.displacementVectorsMm.buffer);
  }
  if (ov.stressValuesMpa?.buffer instanceof ArrayBuffer) buffers.add(ov.stressValuesMpa.buffer);
  return [...buffers];
}

/**
 * Čistá výpočetní rutina vykonávaná uvnitř `compute.worker.ts` (nebo v izolovaném
 * asynchronním fallbacku v bezhlavém testovacím prostředí bez DOM Web Workerů).
 */
export async function executeComputeTaskOnWorkerCore(
  request: ComputeWorkerRequest,
  executedInWorkerThread: boolean,
): Promise<ComputeWorkerResponse> {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  try {
    const p = request.payload;

    if (p.kind === 'mkp-beam-preview') {
      const controller = new AbortController();
      const out = await analyticalBeamPreviewEngine.run(p.jobInput, {
        signal: controller.signal,
        reportProgress: () => undefined,
      });
      if (!out.ok || !out.data) {
        return {
          taskId: request.taskId,
          ok: false,
          workerSlot: request.workerSlot,
          durationMs:
            Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) /
            100,
          executedInWorkerThread,
          error: out.error ?? 'MKP výpočet ve workeru selhal.',
        };
      }
      return {
        taskId: request.taskId,
        ok: true,
        workerSlot: request.workerSlot,
        durationMs:
          Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) /
          100,
        executedInWorkerThread,
        data: { kind: 'mkp-beam-preview', result: out.data },
      };
    }

    if (p.kind === 'mkp-profile-fem') {
      const result = runProfilePhysicsFem(p.femInput);
      return {
        taskId: request.taskId,
        ok: true,
        workerSlot: request.workerSlot,
        durationMs:
          Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) /
          100,
        executedInWorkerThread,
        data: { kind: 'mkp-profile-fem', result },
      };
    }

    // cam-toolpath-post
    let toolpathPlan: ToolpathPlan;
    if (p.operationKind === 'pocket') {
      toolpathPlan = generatePocketToolpath({
        name: p.name,
        boundary: p.boundary,
        stepOverRatio: p.stepOverRatio,
        params: p.params,
      });
    } else if (p.operationKind === 'drill') {
      toolpathPlan = generateDrillToolpath({
        name: p.name,
        holes: p.holes ?? [
          [12, 12],
          [35, 12],
          [12, 33],
          [35, 33],
        ],
        peckDepthMm: p.params.stepDownMm,
        params: p.params,
      });
    } else {
      toolpathPlan = generateContourToolpath({
        name: p.name,
        contour: p.boundary,
        compensation: p.compensation,
        params: p.params,
      });
    }

    const postResult = postProcessToGcode(toolpathPlan, p.machine);
    const roundTrip = verifyGcodeRoundTrip(toolpathPlan, postResult.gcode, p.machine.units);

    return {
      taskId: request.taskId,
      ok: true,
      workerSlot: request.workerSlot,
      durationMs:
        Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) /
        100,
      executedInWorkerThread,
      data: {
        kind: 'cam-toolpath-post',
        result: { toolpathPlan, postResult, roundTrip },
      },
    };
  } catch (err) {
    return {
      taskId: request.taskId,
      ok: false,
      workerSlot: request.workerSlot,
      durationMs:
        Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) /
        100,
      executedInWorkerThread,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
