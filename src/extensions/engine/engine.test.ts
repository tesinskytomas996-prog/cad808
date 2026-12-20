import { describe, expect, it, vi } from 'vitest';
import {
  EngineJobRunner,
  EngineRegistry,
  type Engine,
  type EngineCommand,
} from '../engine';
import { classifySimulationResult } from '../simulation';

describe('extensions/engine', () => {
  it('registruje engine, cachuje výsledky podle verze modelu/parametrů a označuje staré výsledky jako stale', async () => {
    const dispatched: EngineCommand[] = [];
    const runSpy = vi.fn(async (job, ctx) => {
      ctx.reportProgress(50, 'Výpočet…');
      ctx.commandBus?.dispatch({
        type: 'DEMO_APPLY',
        payload: { v: job.payload },
        sourceEngineId: 'mock-engine',
        modelVersion: job.modelVersion,
      });
      return { ok: true, data: { doubled: Number(job.payload) * 2 } };
    });

    const mockEngine: Engine<number, { doubled: number }> = {
      id: 'mock-engine',
      version: '1.2.0',
      kind: 'solver',
      label: 'Mock Engine',
      capabilities: {
        supportsCancellation: true,
        supportsProgress: true,
        executionTarget: 'main-thread',
        implemented: true,
        supportedOperations: ['double'],
      },
      run: runSpy,
    };

    const registry = new EngineRegistry().register(mockEngine);
    const runner = new EngineJobRunner(registry, {
      commandBus: { dispatch: (cmd) => dispatched.push(cmd) },
    });

    const first = await runner.enqueueAndRun<number, { doubled: number }>('mock-engine', {
      modelVersion: 1,
      containsApproximateCrossSection: true,
      parameters: { scale: 2 },
      payload: 21,
    });
    expect(first.fromCache).toBe(false);
    expect(first.output.ok).toBe(true);
    expect(first.output.data?.doubled).toBe(42);
    expect(first.output.provenance.engineVersion).toBe('1.2.0');
    expect(first.output.provenance.containsApproximateCrossSection).toBe(true);
    expect(first.output.provenance.stale).toBe(false);
    expect(dispatched).toHaveLength(1);

    // Druhé spuštění se stejnou verzí a parametry jde z cache
    const second = await runner.enqueueAndRun<number, { doubled: number }>('mock-engine', {
      modelVersion: 1,
      containsApproximateCrossSection: true,
      parameters: { scale: 2 },
      payload: 21,
    });
    expect(second.fromCache).toBe(true);
    expect(runSpy).toHaveBeenCalledTimes(1);

    // Změna verze modelu označí dřívější výsledek jako zastaralý (`stale: true`)
    runner.notifyModelChanged(2);
    expect(runner.getJob(first.jobId)?.result?.provenance.stale).toBe(true);
  });

  it('podporuje zrušení běžící úlohy přes AbortSignal', async () => {
    const slowEngine: Engine<null, null> = {
      id: 'slow-engine',
      version: '1.0.0',
      kind: 'simulation',
      label: 'Slow',
      capabilities: {
        supportsCancellation: true,
        supportsProgress: false,
        executionTarget: 'server-api',
        implemented: true,
        supportedOperations: [],
      },
      async run(_job, ctx) {
        await new Promise((resolve) => setTimeout(resolve, 30));
        if (ctx.signal.aborted) {
          return { ok: false, error: 'Zrušeno' };
        }
        return { ok: true, data: null };
      },
    };

    const registry = new EngineRegistry().register(slowEngine);
    const runner = new EngineJobRunner(registry);
    const promise = runner.enqueueAndRun('slow-engine', {
      modelVersion: 1,
      containsApproximateCrossSection: false,
      parameters: {},
      payload: null,
    });

    const jobId = runner.listJobs()[0]!.jobId;
    expect(runner.cancel(jobId)).toBe(true);
    const result = await promise;
    expect(result.output.ok).toBe(false);
    expect(runner.getJob(jobId)?.status).toBe('cancelled');
  });

  it('klasifikuje simulaci s approximate průřezem jako orientacni a zakazuje tvrzení shody s normami', () => {
    const approx = classifySimulationResult(true);
    expect(approx.classification).toBe('orientacni');
    expect(approx.complianceClaimAllowed).toBe(false);
    expect(approx.notice).toContain('orientační');

    const exact = classifySimulationResult(false);
    expect(exact.classification).toBe('presna-geometrie');
    expect(exact.complianceClaimAllowed).toBe(false);
  });
});
