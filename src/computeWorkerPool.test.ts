import { afterEach, describe, expect, it } from 'vitest';
import { useWorkflowStore } from './app/stores/workflowStore';
import { MACHINE_PROFILE_TEMPLATES } from './extensions/cam';
import {
  AtomicSharedStateDispatcher,
  ComputeWorkerPool,
  ThreadSafeTaskQueue,
  executeComputeTaskOnWorkerCore,
  resetSharedComputeWorkerPool,
  type ComputeWorkerRequest,
  type ComputeWorkerResponse,
  type WorkerPortAdapter,
} from './extensions/engine';
import { SIMULATION_MATERIALS } from './extensions/simulation';

function createSimulatedWorkerAdapter(slotIndex: number): WorkerPortAdapter {
  const listeners = new Set<(response: ComputeWorkerResponse) => void>();
  const errorListeners = new Set<(error: Error) => void>();
  let terminated = false;

  return {
    postMessage: (message: ComputeWorkerRequest) => {
      if (terminated) return;
      // Simulace izolovaného běhu v odděleném worker vlákně přes makro-úlohu
      setTimeout(() => {
        if (terminated) return;
        void executeComputeTaskOnWorkerCore(message, true).then(
          (res) => {
            for (const listener of listeners) {
              listener({ ...res, workerSlot: slotIndex });
            }
          },
          (err) => {
            const error = err instanceof Error ? err : new Error(String(err));
            for (const listener of errorListeners) {
              listener(error);
            }
          },
        );
      }, 5);
    },
    addMessageListener: (handler) => {
      listeners.add(handler);
    },
    addErrorListener: (handler) => {
      errorListeners.add(handler);
    },
    terminate: () => {
      terminated = true;
      listeners.clear();
      errorListeners.clear();
    },
  };
}

describe('ComputeWorkerPool — izolovaná exekuce MKP a CAM, fronta úloh a atomický dispečer', () => {
  afterEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    resetSharedComputeWorkerPool();
  });

  it('ThreadSafeTaskQueue řadí úlohy podle priority, FIFO sekvence a podporuje zrušení přes AbortSignal', () => {
    const queue = new ThreadSafeTaskQueue<{ readonly label: string }>();
    const abortCtrl = new AbortController();

    const lowTask = queue.enqueue({ label: 'low-1' }, { priority: 'low' });
    const normal1 = queue.enqueue({ label: 'normal-1' }, { priority: 'normal' });
    const cancelledTask = queue.enqueue(
      { label: 'cancelled-high' },
      { priority: 'high', signal: abortCtrl.signal },
    );
    const high1 = queue.enqueue({ label: 'high-1' }, { priority: 'high' });
    const normal2 = queue.enqueue({ label: 'normal-2' }, { priority: 'normal' });

    abortCtrl.abort();

    expect(queue.dequeue()?.taskId).toBe(high1.taskId);
    expect(queue.dequeue()?.taskId).toBe(normal1.taskId);
    expect(queue.dequeue()?.taskId).toBe(normal2.taskId);
    expect(queue.dequeue()?.taskId).toBe(lowTask.taskId);
    expect(queue.dequeue()).toBeUndefined();
    expect(cancelledTask.priority).toBe('high');

    const preAborted = new AbortController();
    preAborted.abort();
    expect(() =>
      queue.enqueue({ label: 'never' }, { signal: preAborted.signal }),
    ).toThrow(/zrušena/i);
  });

  it('AtomicSharedStateDispatcher vynucuje CAS bez přepisu zastaralé epochy a inkrementuje Atomics plot', () => {
    const dispatcher = new AtomicSharedStateDispatcher({ count: 0, lastJob: 'none' });
    const observedEpochs: number[] = [];
    const unsubscribe = dispatcher.subscribe((env) => {
      observedEpochs.push(env.epoch);
    });

    const initial = dispatcher.getSnapshot();
    expect(initial.epoch).toBe(1);
    expect(initial.revisionTag).toBe('epoch-00001');

    // Zápis se správnou očekávanou epochou musí uspět
    const casOk = dispatcher.compareAndSwap(
      1,
      (s) => ({ count: s.count + 1, lastJob: 'mkp-step-1' }),
      'worker-slot-0',
    );
    expect(casOk.committed).toBe(true);
    expect(casOk.envelope.epoch).toBe(2);
    expect(casOk.envelope.state.count).toBe(1);
    expect(casOk.envelope.atomicsFenceCount).toBeGreaterThan(initial.atomicsFenceCount);

    // Zápis se zastaralou epochou (1 místo 2) musí být atomicky odmítnut
    const casStale = dispatcher.compareAndSwap(
      1,
      (s) => ({ count: s.count + 999, lastJob: 'stale-overwrite' }),
      'worker-slot-1',
    );
    expect(casStale.committed).toBe(false);
    expect(dispatcher.getSnapshot().state.count).toBe(1);
    expect(dispatcher.getSnapshot().state.lastJob).toBe('mkp-step-1');
    expect(observedEpochs).toEqual([2]);

    unsubscribe();
  });

  it('ComputeWorkerPool paralelně spouští MKP profilovou FEM analýzu i CAM generování přes více worker slotů', async () => {
    const pool = new ComputeWorkerPool({
      poolSize: 2,
      workerFactory: (slot) => createSimulatedWorkerAdapter(slot),
    });

    try {
      expect(pool.getStats().mode).toBe('web-worker-threads');
      expect(pool.getStats().poolSize).toBe(2);

      const machine = MACHINE_PROFILE_TEMPLATES.grblMm!;
      const [mkpRes, camRes] = await Promise.all([
        pool.runMkpSimulation(
          {
            kind: 'mkp-profile-fem',
            femInput: {
              lengthMm: 1500,
              secondMomentInertiaMm4: 265_000,
              sectionHalfHeightMm: 30,
              materialId: 'EN-AW-6060-T66',
              clampPositionsMm: [100, 1400],
              cuttingForceN: 320,
              cuttingPositionMm: 750,
              machiningTempC: 34,
              referenceTempC: 20,
              elementCount: 16,
            },
          },
          { priority: 'high' },
        ),
        pool.runCamGeneration(
          {
            kind: 'cam-toolpath-post',
            operationKind: 'contour',
            name: 'COR 70 frézování drážky',
            boundary: [
              [0, 0],
              [70, 0],
              [70, 45],
              [0, 45],
            ],
            stepOverRatio: 0.45,
            compensation: 'outside',
            params: {
              toolDiameterMm: 6,
              spindleRpm: 12000,
              cutFeedMmMin: 1200,
              plungeFeedMmMin: 300,
              topZMm: 0,
              safeZMm: 15,
              targetDepthMm: 6,
              stepDownMm: 3,
            },
            machine,
          },
          { priority: 'high' },
        ),
      ]);

      expect(mkpRes.response.executedInWorkerThread).toBe(true);
      expect(camRes.response.executedInWorkerThread).toBe(true);
      // Každá souběžná úloha dostala vlastní worker slot (0 a 1)
      expect(mkpRes.response.workerSlot).not.toBe(camRes.response.workerSlot);

      if ('withinElasticLimit' in mkpRes.result) {
        expect(mkpRes.result.nodes.length).toBeGreaterThan(2);
        expect(mkpRes.result.thermalExpansionMm).toBeGreaterThan(0);
        expect(mkpRes.result.withinElasticLimit).toBe(true);
      } else {
        throw new Error('Očekáván výsledek ProfileFemAnalysisResult');
      }

      expect(camRes.result.roundTrip.ok).toBe(true);
      expect(camRes.result.postResult.gcode).toContain('G1');
      expect(pool.getStats().completedTasks).toBe(2);
      expect(pool.getStats().activeWorkers).toBe(0);
      expect(pool.getStats().queuedTasks).toBe(0);
      expect(pool.getStats().atomicEpoch).toBeGreaterThan(2);
    } finally {
      pool.dispose();
    }
  });

  it('ComputeWorkerPool v režimu beam preview i přes workflowStore bezpečně dokončí MKP a CAM bez zablokování', async () => {
    const mat = SIMULATION_MATERIALS[0]!;
    const fallbackPool = new ComputeWorkerPool({
      poolSize: 2,
      workerFactory: () => null,
    });

    try {
      expect(fallbackPool.getStats().mode).toBe('isolated-async-fallback');
      const beam = await fallbackPool.runMkpSimulation({
        kind: 'mkp-beam-preview',
        jobInput: {
          jobId: 'beam-test-1',
          modelVersion: 1,
          containsApproximateCrossSection: false,
          parameters: { spanMm: 1400 },
          payload: {
            spanMm: 1400,
            tributaryWidthMm: 600,
            section: { outerWidthMm: 70, outerHeightMm: 45, wallThicknessMm: 2.2 },
            material: mat,
            windPressurePa: 1200,
            windDirection: [0, 0, 1],
            pointForceN: 0,
            gravityEnabled: true,
            elementSizeMm: 60,
            elementOrder: 'linear',
            containsApproximateCrossSection: false,
            boundaryConditions: [],
          },
        },
      });
      if ('maxDisplacementMm' in beam.result) {
        expect(beam.result.maxDisplacementMm).toBeGreaterThan(0);
      } else {
        throw new Error('Očekáván výsledek AnalyticalBeamResult');
      }
    } finally {
      fallbackPool.dispose();
    }

    // Ověření integrace ve workflowStore (MKP simulace + asynchronní CAM v poolu + zrušení)
    await useWorkflowStore.getState().runSimulation();
    const afterSim = useWorkflowStore.getState();
    expect(afterSim.simulationState.status).toBe('current');
    expect(afterSim.simulationState.result?.maxDisplacementMm).toBeGreaterThan(0);
    expect(afterSim.workerPoolStats.completedTasks).toBeGreaterThanOrEqual(1);

    const camOk = await useWorkflowStore.getState().generateCamToolpathInWorkerPool();
    expect(camOk).toBe(true);
    const afterCam = useWorkflowStore.getState();
    expect(afterCam.camState.status).toBe('current');
    expect(afterCam.camState.roundTrip?.ok).toBe(true);
    expect(afterCam.workerPoolStats.completedTasks).toBeGreaterThanOrEqual(2);

    // Ověření zrušení běžící simulace
    const pendingSim = useWorkflowStore.getState().runSimulation();
    useWorkflowStore.getState().cancelSimulation();
    await pendingSim;
    expect(useWorkflowStore.getState().simulationState.status).toBe('cancelled');
  });
});
