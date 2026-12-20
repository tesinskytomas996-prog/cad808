import { create } from 'zustand';
import { createWindowFrameAssembly } from '../../extensions/assembly/windowFrameSample';
import type { AssemblyDocument } from '../../extensions/assembly/schema';
import {
  MACHINE_PROFILE_TEMPLATES,
  buildAggregatedCuttingList,
  generateContourToolpath,
  generateDrillToolpath,
  generatePocketToolpath,
  postProcessToGcode,
  verifyGcodeRoundTrip,
  type CuttingListSummary,
  type GcodeRoundTripReport,
  type PostProcessResult,
  type ToolpathPlan,
} from '../../extensions/cam';
import {
  EngineJobRunner,
  EngineRegistry,
} from '../../extensions/engine/engineCore';
import {
  getSharedComputeWorkerPool,
  type ComputeWorkerPoolStats,
} from '../../extensions/engine/computeWorkerPool';
import {
  SIMULATION_MATERIALS,
  analyticalBeamPreviewEngine,
  type AnalyticalBeamResult,
} from '../../extensions/simulation';
import { CommandHistory, type HistoryMeta, type ICommand } from '../commands';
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
} from '../workspaceSchemas';

/**
 * Zustand store pro pracovní postupy Simulace a Výroba (KROK 9).
 *
 * Pravidla:
 * - ZÁMĚRNĚ nezávislý na `uiStore` a `selectionStore`.
 * - Každá úprava parametrů jde přes `CommandHistory` (Command Pattern s Undo/Redo).
 * - Každá změna rozměrů okna nebo příznaku `approximate` okamžitě zvýší `modelVersion`
 *   a označí dřívější výsledky simulace i CAM jako `stale` (zastaralé).
 */

export type ResultUiStatus = 'idle' | 'running' | 'current' | 'stale' | 'error' | 'cancelled';

export interface WorkflowModelParams {
  readonly windowDims: WindowDimensionsInput;
  readonly containsApproximateCrossSection: boolean;
  readonly simulation: SimulationInputValues;
  readonly cam: CamInputValues;
}

export const DEFAULT_WORKFLOW_PARAMS: WorkflowModelParams = {
  windowDims: {
    widthMm: 1200,
    heightMm: 1500,
    systemCode: 'COR 60',
    transomCount: 1,
  },
  containsApproximateCrossSection: true,
  simulation: {
    materialId: 'en-aw-6063-t5',
    fixedSupportRef: 'rail-bottom:face:bottom',
    windPressurePa: 1200,
    windDirX: 0,
    windDirY: 0,
    windDirZ: 1,
    pointForceN: 0,
    gravityEnabled: true,
    meshElementSizeMm: 40,
    meshOrder: 'linear',
    deformationScale: 10,
  },
  cam: {
    machineId: 'grblMm',
    operationKind: 'contour',
    toolDiameterMm: 6,
    spindleRpm: 12000,
    cutFeedMmMin: 1200,
    plungeFeedMmMin: 300,
    topZMm: 0,
    safeZMm: 15,
    targetDepthMm: 6,
    stepDownMm: 3,
    stepOverRatio: 0.45,
    compensation: 'outside',
  },
};

export function createUpdateWindowCommand(
  prev: WindowDimensionsInput,
  next: WindowDimensionsInput,
): ICommand<WorkflowModelParams> {
  return {
    label: `Změna rámu na ${next.widthMm}×${next.heightMm} mm (${next.systemCode})`,
    execute: (state) => ({ ...state, windowDims: next }),
    undo: (state) => ({ ...state, windowDims: prev }),
  };
}

export function createToggleApproximateCommand(
  prev: boolean,
  next: boolean,
): ICommand<WorkflowModelParams> {
  return {
    label: next ? 'Použít náhradní (approximate) průřez' : 'Použít přesný DXF obrys',
    execute: (state) => ({ ...state, containsApproximateCrossSection: next }),
    undo: (state) => ({ ...state, containsApproximateCrossSection: prev }),
  };
}

export function createUpdateSimulationCommand(
  prev: SimulationInputValues,
  next: SimulationInputValues,
): ICommand<WorkflowModelParams> {
  return {
    label: `Úprava simulace (${next.windPressurePa} Pa, síť ${next.meshElementSizeMm} mm)`,
    execute: (state) => ({ ...state, simulation: next }),
    undo: (state) => ({ ...state, simulation: prev }),
  };
}

export function createUpdateCamCommand(
  prev: CamInputValues,
  next: CamInputValues,
): ICommand<WorkflowModelParams> {
  return {
    label: `Úprava CAM (${next.operationKind}, Ø${next.toolDiameterMm} mm)`,
    execute: (state) => ({ ...state, cam: next }),
    undo: (state) => ({ ...state, cam: prev }),
  };
}

function buildAssemblyFromParams(params: WorkflowModelParams): AssemblyDocument {
  const base = createWindowFrameAssembly({
    widthMm: params.windowDims.widthMm,
    heightMm: params.windowDims.heightMm,
    sectionWidthMm: params.windowDims.systemCode === 'COR 70' ? 70 : params.windowDims.systemCode === 'COR 2000' ? 50 : 60,
    sectionHeightMm: 45,
    wallThicknessMm: 2.2,
  });
  return {
    ...base,
    components: base.components.map((c) => ({
      ...c,
      approximate: params.containsApproximateCrossSection,
      crossSectionSource: params.containsApproximateCrossSection ? 'equivalent' : 'contour',
    })),
  };
}

export function buildProfileContourForCam(widthMm: number, heightMm: number): readonly (readonly [number, number])[] {
  const w = Math.max(40, Math.min(200, widthMm));
  const h = Math.max(30, Math.min(120, heightMm));
  return [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ];
}

export interface SimulationStateSlice {
  readonly status: ResultUiStatus;
  readonly progress: number;
  readonly progressMessage: string;
  readonly result: AnalyticalBeamResult | null;
  readonly resultModelVersion: number | null;
  readonly resultRevisionHash: string | null;
  readonly error: string | null;
  readonly activeJobId: string | null;
}

export interface CamStateSlice {
  readonly status: ResultUiStatus;
  readonly cuttingList: CuttingListSummary;
  readonly toolpathPlan: ToolpathPlan | null;
  readonly postResult: PostProcessResult | null;
  readonly roundTrip: GcodeRoundTripReport | null;
  readonly validationWarnings: readonly string[];
  readonly resultModelVersion: number | null;
  readonly revisionHash: string;
  readonly error: string | null;
  readonly backplotPlaying: boolean;
  readonly backplotStep: number;
}

const simRegistry = new EngineRegistry().register(analyticalBeamPreviewEngine);
const simRunner = new EngineJobRunner(simRegistry);
const commandHistory = new CommandHistory<WorkflowModelParams>(60);

function computeModelRevision(modelVersion: number, params: WorkflowModelParams): string {
  return computeRevisionHash({
    modelVersion,
    windowDims: params.windowDims,
    containsApproximateCrossSection: params.containsApproximateCrossSection,
    simulation: params.simulation,
    cam: params.cam,
  });
}

function createInitialCamSlice(params: WorkflowModelParams, modelVersion: number): CamStateSlice {
  const assembly = buildAssemblyFromParams(params);
  const cuttingList = buildAggregatedCuttingList(assembly);
  return {
    status: 'idle',
    cuttingList,
    toolpathPlan: null,
    postResult: null,
    roundTrip: null,
    validationWarnings: params.containsApproximateCrossSection
      ? ['Sestava obsahuje náhradní (approximate) průřez — před výrobou importujte přesný DXF.']
      : [],
    resultModelVersion: null,
    revisionHash: computeModelRevision(modelVersion, params),
    error: null,
    backplotPlaying: false,
    backplotStep: 0,
  };
}

export interface WorkflowStoreState {
  readonly modelVersion: number;
  readonly params: WorkflowModelParams;
  readonly historyMeta: HistoryMeta;
  readonly windowErrors: FieldErrorMap;
  readonly simulationErrors: FieldErrorMap;
  readonly camErrors: FieldErrorMap;
  readonly simulationState: SimulationStateSlice;
  readonly camState: CamStateSlice;
  readonly workerPoolStats: ComputeWorkerPoolStats;
  readonly exportDialogOpen: boolean;

  updateWindowDims: (next: Partial<WindowDimensionsInput>) => boolean;
  setContainsApproximate: (approx: boolean) => void;
  updateSimulationParams: (next: Partial<SimulationInputValues>) => boolean;
  updateCamParams: (next: Partial<CamInputValues>) => boolean;
  undo: () => void;
  redo: () => void;

  runSimulation: () => Promise<void>;
  cancelSimulation: () => void;
  setDeformationScaleImmediate: (scale: number) => void;

  generateCamToolpath: () => boolean;
  generateCamToolpathInWorkerPool: () => Promise<boolean>;
  setBackplotPlaying: (playing: boolean) => void;
  setBackplotStep: (step: number) => void;
  setExportDialogOpen: (open: boolean) => void;
  resetWorkflow: () => void;
}

function markStaleAfterModelChange(
  state: WorkflowStoreState,
  nextParams: WorkflowModelParams,
  nextModelVersion: number,
  markSimStale: boolean,
  markCamStale: boolean,
): Pick<WorkflowStoreState, 'simulationState' | 'camState'> {
  simRunner.notifyModelChanged(nextModelVersion);
  const nextAssembly = buildAssemblyFromParams(nextParams);
  const nextCuttingList = buildAggregatedCuttingList(nextAssembly);
  const revHash = computeModelRevision(nextModelVersion, nextParams);

  const simStatus: ResultUiStatus =
    markSimStale && state.simulationState.result
      ? 'stale'
      : state.simulationState.status;
  const camStatus: ResultUiStatus =
    markCamStale && state.camState.toolpathPlan
      ? 'stale'
      : state.camState.status;

  const warnings: string[] = [];
  if (nextParams.containsApproximateCrossSection) {
    warnings.push(
      'Sestava obsahuje náhradní (approximate) průřez — délky a hmotnosti jsou přibližné.',
    );
  }
  if (camStatus === 'stale') {
    warnings.push('Model nebo řezné parametry se změnily — dráha i G-kód jsou zastaralé.');
  }

  return {
    simulationState: {
      ...state.simulationState,
      status: simStatus,
    },
    camState: {
      ...state.camState,
      status: camStatus,
      cuttingList: nextCuttingList,
      validationWarnings: [
        ...warnings,
        ...(state.camState.toolpathPlan?.warnings ?? []),
      ].filter((v, i, arr) => arr.indexOf(v) === i),
      revisionHash: revHash,
    },
  };
}

let simPollTimer: ReturnType<typeof setInterval> | null = null;
let activeSimAbortController: AbortController | null = null;

function stopSimPoll() {
  if (simPollTimer !== null) {
    clearInterval(simPollTimer);
    simPollTimer = null;
  }
}

export const useWorkflowStore = create<WorkflowStoreState>((set, get) => ({
  modelVersion: 1,
  params: DEFAULT_WORKFLOW_PARAMS,
  historyMeta: commandHistory.getMeta(),
  windowErrors: {},
  simulationErrors: {},
  camErrors: {},
  simulationState: {
    status: 'idle',
    progress: 0,
    progressMessage: 'Simulace ještě nebyla spuštěna.',
    result: null,
    resultModelVersion: null,
    resultRevisionHash: null,
    error: null,
    activeJobId: null,
  },
  camState: createInitialCamSlice(DEFAULT_WORKFLOW_PARAMS, 1),
  workerPoolStats: getSharedComputeWorkerPool().getStats(),
  exportDialogOpen: false,

  updateWindowDims: (patch) => {
    const cur = get();
    const candidate = { ...cur.params.windowDims, ...patch };
    const parsed = windowDimensionsSchema.safeParse(candidate);
    if (!parsed.success) {
      set({ windowErrors: collectZodFieldErrors(parsed.error) });
      return false;
    }
    const cmd = createUpdateWindowCommand(cur.params.windowDims, parsed.data);
    const nextParams = commandHistory.execute(cmd, cur.params);
    const nextVersion = cur.modelVersion + 1;
    set({
      params: nextParams,
      modelVersion: nextVersion,
      historyMeta: commandHistory.getMeta(),
      windowErrors: {},
      ...markStaleAfterModelChange(cur, nextParams, nextVersion, true, true),
    });
    return true;
  },

  setContainsApproximate: (approx) => {
    const cur = get();
    if (cur.params.containsApproximateCrossSection === approx) return;
    const cmd = createToggleApproximateCommand(cur.params.containsApproximateCrossSection, approx);
    const nextParams = commandHistory.execute(cmd, cur.params);
    const nextVersion = cur.modelVersion + 1;
    set({
      params: nextParams,
      modelVersion: nextVersion,
      historyMeta: commandHistory.getMeta(),
      ...markStaleAfterModelChange(cur, nextParams, nextVersion, true, true),
    });
  },

  updateSimulationParams: (patch) => {
    const cur = get();
    const candidate = { ...cur.params.simulation, ...patch };
    const parsed = simulationInputSchema.safeParse(candidate);
    if (!parsed.success) {
      set({ simulationErrors: collectZodFieldErrors(parsed.error) });
      return false;
    }
    const cmd = createUpdateSimulationCommand(cur.params.simulation, parsed.data);
    const nextParams = commandHistory.execute(cmd, cur.params);
    const onlyScaleChanged =
      Object.keys(patch).length === 1 && 'deformationScale' in patch;
    const nextVersion = onlyScaleChanged ? cur.modelVersion : cur.modelVersion + 1;
    set({
      params: nextParams,
      modelVersion: nextVersion,
      historyMeta: commandHistory.getMeta(),
      simulationErrors: {},
      ...markStaleAfterModelChange(cur, nextParams, nextVersion, !onlyScaleChanged, false),
    });
    return true;
  },

  updateCamParams: (patch) => {
    const cur = get();
    const candidate = { ...cur.params.cam, ...patch };
    const parsed = camInputSchema.safeParse(candidate);
    if (!parsed.success) {
      set({ camErrors: collectZodFieldErrors(parsed.error) });
      return false;
    }
    const cmd = createUpdateCamCommand(cur.params.cam, parsed.data);
    const nextParams = commandHistory.execute(cmd, cur.params);
    const nextVersion = cur.modelVersion + 1;
    set({
      params: nextParams,
      modelVersion: nextVersion,
      historyMeta: commandHistory.getMeta(),
      camErrors: {},
      ...markStaleAfterModelChange(cur, nextParams, nextVersion, false, true),
    });
    return true;
  },

  undo: () => {
    const cur = get();
    const prevParams = commandHistory.undo(cur.params);
    if (!prevParams) return;
    const nextVersion = cur.modelVersion + 1;
    set({
      params: prevParams,
      modelVersion: nextVersion,
      historyMeta: commandHistory.getMeta(),
      windowErrors: {},
      simulationErrors: {},
      camErrors: {},
      ...markStaleAfterModelChange(cur, prevParams, nextVersion, true, true),
    });
  },

  redo: () => {
    const cur = get();
    const nextParams = commandHistory.redo(cur.params);
    if (!nextParams) return;
    const nextVersion = cur.modelVersion + 1;
    set({
      params: nextParams,
      modelVersion: nextVersion,
      historyMeta: commandHistory.getMeta(),
      windowErrors: {},
      simulationErrors: {},
      camErrors: {},
      ...markStaleAfterModelChange(cur, nextParams, nextVersion, true, true),
    });
  },

  runSimulation: async () => {
    const cur = get();
    const parsed = simulationInputSchema.safeParse(cur.params.simulation);
    if (!parsed.success) {
      set({
        simulationErrors: collectZodFieldErrors(parsed.error),
        simulationState: {
          ...cur.simulationState,
          status: 'error',
          error: 'Opravte neplatné vstupní hodnoty simulace.',
          progressMessage: 'Validace selhala.',
        },
      });
      return;
    }

    const material =
      SIMULATION_MATERIALS.find((m) => m.id === parsed.data.materialId) ?? SIMULATION_MATERIALS[0]!;
    const sectionW =
      cur.params.windowDims.systemCode === 'COR 70'
        ? 70
        : cur.params.windowDims.systemCode === 'COR 2000'
          ? 50
          : 60;
    const revHash = computeModelRevision(cur.modelVersion, cur.params);
    const runModelVersion = cur.modelVersion;

    const boundaryConditions = [
      { id: 'bc-fix', kind: 'fixed-support' as const, targetRef: parsed.data.fixedSupportRef },
      {
        id: 'bc-wind',
        kind: 'pressure' as const,
        targetRef: 'frame:front-face',
        pressurePa: parsed.data.windPressurePa,
      },
      ...(parsed.data.pointForceN > 0
        ? [
            {
              id: 'bc-force',
              kind: 'force' as const,
              targetRef: 'transom-mid:center',
              vectorN: [0, 0, parsed.data.pointForceN] as const,
            },
          ]
        : []),
      ...(parsed.data.gravityEnabled
        ? [{ id: 'bc-grav', kind: 'gravity' as const, accelerationMs2: [0, -9.81, 0] as const }]
        : []),
    ];

    const pool = getSharedComputeWorkerPool();
    activeSimAbortController?.abort();
    const abortController = new AbortController();
    activeSimAbortController = abortController;
    const taskId = `mkp-${runModelVersion}-${Date.now()}`;

    set({
      simulationErrors: {},
      simulationState: {
        ...cur.simulationState,
        status: 'running',
        progress: 10,
        progressMessage: 'MKP simulace spuštěna ve vyhrazeném worker vlákně…',
        error: null,
        activeJobId: taskId,
      },
      workerPoolStats: pool.getStats(),
    });

    stopSimPoll();
    simPollTimer = setInterval(() => {
      set((s) => ({
        workerPoolStats: pool.getStats(),
        simulationState:
          s.simulationState.status === 'running'
            ? {
                ...s.simulationState,
                progress: Math.min(90, s.simulationState.progress + 18),
              }
            : s.simulationState,
      }));
    }, 55);

    try {
      const { result } = await pool.runMkpSimulation(
        {
          kind: 'mkp-beam-preview',
          jobInput: {
            jobId: taskId,
            modelVersion: runModelVersion,
            containsApproximateCrossSection: cur.params.containsApproximateCrossSection,
            parameters: {
              ...parsed.data,
              widthMm: cur.params.windowDims.widthMm,
              heightMm: cur.params.windowDims.heightMm,
              systemCode: cur.params.windowDims.systemCode,
              approx: cur.params.containsApproximateCrossSection,
            },
            payload: {
              spanMm: cur.params.windowDims.heightMm,
              tributaryWidthMm: cur.params.windowDims.widthMm * 0.5,
              section: { outerWidthMm: sectionW, outerHeightMm: 45, wallThicknessMm: 2.2 },
              material,
              windPressurePa: parsed.data.windPressurePa,
              windDirection: [parsed.data.windDirX, parsed.data.windDirY, parsed.data.windDirZ],
              pointForceN: parsed.data.pointForceN,
              gravityEnabled: parsed.data.gravityEnabled,
              elementSizeMm: parsed.data.meshElementSizeMm,
              elementOrder: parsed.data.meshOrder,
              containsApproximateCrossSection: cur.params.containsApproximateCrossSection,
              boundaryConditions,
              frameWidthMm: cur.params.windowDims.widthMm,
              frameHeightMm: cur.params.windowDims.heightMm,
            },
          },
        },
        { priority: 'high', signal: abortController.signal },
      );

      stopSimPoll();
      if (activeSimAbortController === abortController) {
        activeSimAbortController = null;
      }

      if (get().simulationState.status === 'cancelled' || abortController.signal.aborted) {
        set((s) => ({
          simulationState: {
            ...s.simulationState,
            status: 'cancelled',
            progress: 0,
            progressMessage: 'Úloha simulace byla zrušena uživatelem.',
            activeJobId: null,
          },
          workerPoolStats: pool.getStats(),
        }));
        return;
      }

      const isStaleNow = get().modelVersion !== runModelVersion;
      set({
        simulationState: {
          status: isStaleNow ? 'stale' : 'current',
          progress: 100,
          progressMessage: isStaleNow
            ? 'Výsledek zastaral během výpočtu.'
            : 'MKP simulace ve worker poolu dokončena.',
          result: result as AnalyticalBeamResult,
          resultModelVersion: runModelVersion,
          resultRevisionHash: revHash,
          error: null,
          activeJobId: null,
        },
        workerPoolStats: pool.getStats(),
      });
    } catch (err) {
      stopSimPoll();
      if (activeSimAbortController === abortController) {
        activeSimAbortController = null;
      }
      const message = err instanceof Error ? err.message : String(err);
      const wasCancelled =
        get().simulationState.status === 'cancelled' ||
        abortController.signal.aborted ||
        message.includes('zrušena');
      set((s) => ({
        simulationState: {
          ...s.simulationState,
          status: wasCancelled ? 'cancelled' : 'error',
          progress: 0,
          error: wasCancelled ? null : message,
          progressMessage: wasCancelled ? 'Úloha simulace byla zrušena uživatelem.' : message,
          activeJobId: null,
        },
        workerPoolStats: pool.getStats(),
      }));
    }
  },

  cancelSimulation: () => {
    stopSimPoll();
    activeSimAbortController?.abort();
    activeSimAbortController = null;
    const jobId = get().simulationState.activeJobId;
    if (jobId) {
      simRunner.cancel(jobId);
    }
    set((s) => ({
      simulationState: {
        ...s.simulationState,
        status: 'cancelled',
        progress: 0,
        progressMessage: 'Úloha simulace byla zrušena.',
        activeJobId: null,
      },
      workerPoolStats: getSharedComputeWorkerPool().getStats(),
    }));
  },

  setDeformationScaleImmediate: (scale) => {
    const clamped = Math.max(0, Math.min(100, Number.isFinite(scale) ? scale : 0));
    set((s) => ({
      params: {
        ...s.params,
        simulation: { ...s.params.simulation, deformationScale: clamped },
      },
    }));
  },

  generateCamToolpath: () => {
    const cur = get();
    const parsed = camInputSchema.safeParse(cur.params.cam);
    if (!parsed.success) {
      set({
        camErrors: collectZodFieldErrors(parsed.error),
        camState: {
          ...cur.camState,
          status: 'error',
          error: 'Opravte chyby v řezných parametrech.',
        },
      });
      return false;
    }

    const cam = parsed.data;
    const machine = MACHINE_PROFILE_TEMPLATES[cam.machineId] ?? MACHINE_PROFILE_TEMPLATES.grblMm!;
    const contour = buildProfileContourForCam(
      cur.params.windowDims.systemCode === 'COR 70' ? 70 : cur.params.windowDims.systemCode === 'COR 2000' ? 50 : 60,
      45,
    );

    const cuttingParams = {
      toolDiameterMm: cam.toolDiameterMm,
      spindleRpm: cam.spindleRpm,
      cutFeedMmMin: cam.cutFeedMmMin,
      plungeFeedMmMin: cam.plungeFeedMmMin,
      topZMm: cam.topZMm,
      safeZMm: cam.safeZMm,
      targetDepthMm: cam.targetDepthMm,
      stepDownMm: cam.stepDownMm,
    };

    try {
      let plan: ToolpathPlan;
      if (cam.operationKind === 'pocket') {
        plan = generatePocketToolpath({
          name: `Kapsa ${cur.params.windowDims.systemCode}`,
          boundary: contour,
          stepOverRatio: cam.stepOverRatio,
          params: cuttingParams,
        });
      } else if (cam.operationKind === 'drill') {
        plan = generateDrillToolpath({
          name: `Odvodňovací otvory ${cur.params.windowDims.systemCode}`,
          holes: [
            [12, 12],
            [35, 12],
            [12, 33],
            [35, 33],
          ],
          peckDepthMm: cam.stepDownMm,
          params: cuttingParams,
        });
      } else {
        plan = generateContourToolpath({
          name: `Obrys ${cur.params.windowDims.systemCode}`,
          contour,
          compensation: cam.compensation,
          params: cuttingParams,
        });
      }

      const post = postProcessToGcode(plan, machine);
      const roundTrip = verifyGcodeRoundTrip(plan, post.gcode, machine.units);
      const warnings = [...plan.warnings, ...post.warnings, ...roundTrip.warnings];
      if (cur.params.containsApproximateCrossSection) {
        warnings.unshift(
          'Profil je označen jako approximate — před výrobou ověřte DXF konturu a délky řezů.',
        );
      }

      const revHash = computeModelRevision(cur.modelVersion, cur.params);
      const assembly = buildAssemblyFromParams(cur.params);
      const cuttingList = buildAggregatedCuttingList(assembly);

      set({
        camErrors: {},
        camState: {
          status: roundTrip.ok ? 'current' : 'error',
          cuttingList,
          toolpathPlan: plan,
          postResult: post,
          roundTrip,
          validationWarnings: warnings.filter((v, i, arr) => arr.indexOf(v) === i),
          resultModelVersion: cur.modelVersion,
          revisionHash: revHash,
          error: roundTrip.ok ? null : roundTrip.errors.join(' | '),
          backplotPlaying: false,
          backplotStep: plan.moves.length,
        },
      });
      return roundTrip.ok;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set((s) => ({
        camState: {
          ...s.camState,
          status: 'error',
          error: message,
          validationWarnings: [message],
        },
      }));
      return false;
    }
  },

  generateCamToolpathInWorkerPool: async () => {
    const cur = get();
    const parsed = camInputSchema.safeParse(cur.params.cam);
    if (!parsed.success) {
      set({
        camErrors: collectZodFieldErrors(parsed.error),
        camState: {
          ...cur.camState,
          status: 'error',
          error: 'Opravte chyby v řezných parametrech.',
        },
      });
      return false;
    }

    const cam = parsed.data;
    const machine = MACHINE_PROFILE_TEMPLATES[cam.machineId] ?? MACHINE_PROFILE_TEMPLATES.grblMm!;
    const contour = buildProfileContourForCam(
      cur.params.windowDims.systemCode === 'COR 70' ? 70 : cur.params.windowDims.systemCode === 'COR 2000' ? 50 : 60,
      45,
    );
    const pool = getSharedComputeWorkerPool();
    const runModelVersion = cur.modelVersion;
    const revHash = computeModelRevision(runModelVersion, cur.params);

    set((s) => ({
      camErrors: {},
      camState: { ...s.camState, status: 'running', error: null },
      workerPoolStats: pool.getStats(),
    }));

    try {
      const { result } = await pool.runCamGeneration(
        {
          kind: 'cam-toolpath-post',
          operationKind: cam.operationKind,
          name:
            cam.operationKind === 'pocket'
              ? `Kapsa ${cur.params.windowDims.systemCode}`
              : cam.operationKind === 'drill'
                ? `Odvodňovací otvory ${cur.params.windowDims.systemCode}`
                : `Obrys ${cur.params.windowDims.systemCode}`,
          boundary: contour,
          holes: [
            [12, 12],
            [35, 12],
            [12, 33],
            [35, 33],
          ],
          stepOverRatio: cam.stepOverRatio,
          compensation: cam.compensation,
          params: {
            toolDiameterMm: cam.toolDiameterMm,
            spindleRpm: cam.spindleRpm,
            cutFeedMmMin: cam.cutFeedMmMin,
            plungeFeedMmMin: cam.plungeFeedMmMin,
            topZMm: cam.topZMm,
            safeZMm: cam.safeZMm,
            targetDepthMm: cam.targetDepthMm,
            stepDownMm: cam.stepDownMm,
          },
          machine,
        },
        { priority: 'high' },
      );

      const { toolpathPlan: plan, postResult: post, roundTrip } = result;
      const warnings = [...plan.warnings, ...post.warnings, ...roundTrip.warnings];
      if (cur.params.containsApproximateCrossSection) {
        warnings.unshift(
          'Profil je označen jako approximate — před výrobou ověřte DXF konturu a délky řezů.',
        );
      }

      const assembly = buildAssemblyFromParams(cur.params);
      const cuttingList = buildAggregatedCuttingList(assembly);
      const isStaleNow = get().modelVersion !== runModelVersion;

      set({
        camErrors: {},
        camState: {
          status: !roundTrip.ok ? 'error' : isStaleNow ? 'stale' : 'current',
          cuttingList,
          toolpathPlan: plan,
          postResult: post,
          roundTrip,
          validationWarnings: warnings.filter((v, i, arr) => arr.indexOf(v) === i),
          resultModelVersion: runModelVersion,
          revisionHash: revHash,
          error: roundTrip.ok ? null : roundTrip.errors.join(' | '),
          backplotPlaying: false,
          backplotStep: plan.moves.length,
        },
        workerPoolStats: pool.getStats(),
      });
      return roundTrip.ok;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set((s) => ({
        camState: {
          ...s.camState,
          status: 'error',
          error: message,
          validationWarnings: [message],
        },
        workerPoolStats: pool.getStats(),
      }));
      return false;
    }
  },

  setBackplotPlaying: (backplotPlaying) =>
    set((s) => ({ camState: { ...s.camState, backplotPlaying } })),

  setBackplotStep: (step) =>
    set((s) => {
      const max = s.camState.toolpathPlan?.moves.length ?? 0;
      return {
        camState: {
          ...s.camState,
          backplotStep: Math.max(0, Math.min(max, Math.round(step))),
        },
      };
    }),

  setExportDialogOpen: (exportDialogOpen) => set({ exportDialogOpen }),

  resetWorkflow: () => {
    stopSimPoll();
    activeSimAbortController?.abort();
    activeSimAbortController = null;
    commandHistory.clear();
    simRunner.notifyModelChanged(1);
    set({
      modelVersion: 1,
      params: DEFAULT_WORKFLOW_PARAMS,
      historyMeta: commandHistory.getMeta(),
      windowErrors: {},
      simulationErrors: {},
      camErrors: {},
      simulationState: {
        status: 'idle',
        progress: 0,
        progressMessage: 'Simulace ještě nebyla spuštěna.',
        result: null,
        resultModelVersion: null,
        resultRevisionHash: null,
        error: null,
        activeJobId: null,
      },
      camState: createInitialCamSlice(DEFAULT_WORKFLOW_PARAMS, 1),
      workerPoolStats: getSharedComputeWorkerPool().getStats(),
      exportDialogOpen: false,
    });
  },
}));
