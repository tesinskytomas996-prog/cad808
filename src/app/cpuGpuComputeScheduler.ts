import { ParallelComputeWorkerPool } from './computeWorkerPool';

/**
 * Multithread CPU/GPU plánovač výpočetní pipeline.
 * Rozděluje úlohy generování drah, meshingu, MKP fyziky a simulace mezi dostupná
 * jádra CPU a odděluje je od GPU fronty (upload bufferů, instancing, renderování),
 * aby výpočty i vizualizace běžely v reálném čase bez zasekávání.
 */

export type ComputeDomain = 'cpu' | 'gpu';

export type PipelineTaskCategory =
  | 'meshing'
  | 'toolpath'
  | 'fem_physics'
  | 'bvh_collision'
  | 'simulation'
  | 'gpu_upload'
  | 'instance_culling'
  | 'shader_render'
  | 'field_heatmap';

export interface ScheduledTaskSpec<TPayload, TResult> {
  readonly id: string;
  readonly category: PipelineTaskCategory;
  readonly payload: TPayload;
  readonly priority?: number;
  readonly signal?: AbortSignal;
  readonly estimatedGpuMs?: number;
  readonly execute: (payload: TPayload, signal: AbortSignal) => Promise<TResult> | TResult;
}

export interface CpuGpuSchedulerStats {
  readonly cpuCoresDetected: number;
  readonly cpuPoolWorkers: number;
  readonly gpuQueueLength: number;
  readonly gpuFrameBudgetMs: number;
  readonly routedToCpuCount: number;
  readonly routedToGpuCount: number;
  readonly cpuActiveWorkers: number;
  readonly cpuCompletedCount: number;
  readonly gpuCompletedCount: number;
}

const GPU_CATEGORIES = new Set<PipelineTaskCategory>([
  'gpu_upload',
  'instance_culling',
  'shader_render',
  'field_heatmap',
]);

export function routeTaskToDomain(category: PipelineTaskCategory): ComputeDomain {
  return GPU_CATEGORIES.has(category) ? 'gpu' : 'cpu';
}

export function detectAvailableCpuCores(): number {
  if (typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)) {
    return Math.max(1, Math.min(32, Math.floor(navigator.hardwareConcurrency)));
  }
  return 4;
}

interface PendingGpuTask {
  readonly priority: number;
  readonly estimatedMs: number;
  readonly run: () => Promise<void>;
}

export class CpuGpuComputeScheduler {
  private readonly cpuCoresDetected: number;
  private readonly cpuPool: ParallelComputeWorkerPool;
  private readonly gpuFrameBudgetMs: number;
  private readonly gpuQueue: PendingGpuTask[] = [];
  private gpuFlushing = false;
  private routedToCpuCount = 0;
  private routedToGpuCount = 0;
  private gpuCompletedCount = 0;

  constructor(options?: {
    readonly cpuWorkerCount?: number;
    readonly gpuFrameBudgetMs?: number;
  }) {
    this.cpuCoresDetected = detectAvailableCpuCores();
    // Ponecháme 1 jádro pro hlavní vlákno UI / prohlížeče
    const defaultWorkers = Math.max(1, this.cpuCoresDetected - 1);
    const workers = options?.cpuWorkerCount ?? defaultWorkers;
    this.cpuPool = new ParallelComputeWorkerPool(workers);
    this.gpuFrameBudgetMs = Math.max(2, options?.gpuFrameBudgetMs ?? 8);
  }

  submit<TPayload, TResult>(spec: ScheduledTaskSpec<TPayload, TResult>): Promise<TResult> {
    const domain = routeTaskToDomain(spec.category);

    if (domain === 'cpu') {
      this.routedToCpuCount += 1;
      const poolKind =
        spec.category === 'meshing'
          ? 'meshing'
          : spec.category === 'bvh_collision'
            ? 'tolerance'
            : 'custom';
      return this.cpuPool.submit({
        id: spec.id,
        kind: poolKind,
        priority: spec.priority ?? this.defaultPriority(spec.category),
        payload: spec.payload,
        signal: spec.signal,
        execute: spec.execute,
      });
    }

    this.routedToGpuCount += 1;
    const priority = spec.priority ?? this.defaultPriority(spec.category);
    const estimatedMs = Math.max(0.2, spec.estimatedGpuMs ?? 1.5);

    return new Promise<TResult>((resolve, reject) => {
      if (spec.signal?.aborted) {
        reject(new Error(`GPU úloha "${spec.id}" byla zrušena před spuštěním.`));
        return;
      }

      const entry: PendingGpuTask = {
        priority,
        estimatedMs,
        run: async () => {
          if (spec.signal?.aborted) {
            reject(new Error(`GPU úloha "${spec.id}" byla zrušena.`));
            return;
          }
          try {
            const controller = new AbortController();
            const onAbort = () => controller.abort();
            spec.signal?.addEventListener('abort', onAbort, { once: true });
            const result = await spec.execute(spec.payload, controller.signal);
            spec.signal?.removeEventListener('abort', onAbort);
            this.gpuCompletedCount += 1;
            resolve(result);
          } catch (err) {
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        },
      };

      this.gpuQueue.push(entry);
      this.gpuQueue.sort((a, b) => b.priority - a.priority);
      this.scheduleGpuFlush();
    });
  }

  getStats(): CpuGpuSchedulerStats {
    const cpu = this.cpuPool.getStats();
    return {
      cpuCoresDetected: this.cpuCoresDetected,
      cpuPoolWorkers: cpu.maxConcurrency,
      gpuQueueLength: this.gpuQueue.length,
      gpuFrameBudgetMs: this.gpuFrameBudgetMs,
      routedToCpuCount: this.routedToCpuCount,
      routedToGpuCount: this.routedToGpuCount,
      cpuActiveWorkers: cpu.activeWorkers,
      cpuCompletedCount: cpu.completedCount,
      gpuCompletedCount: this.gpuCompletedCount,
    };
  }

  cancelCpuQueue(): number {
    return this.cpuPool.cancelAll();
  }

  private defaultPriority(category: PipelineTaskCategory): number {
    switch (category) {
      case 'bvh_collision':
        return 12;
      case 'gpu_upload':
        return 11;
      case 'shader_render':
        return 10;
      case 'toolpath':
        return 8;
      case 'fem_physics':
        return 7;
      case 'meshing':
        return 6;
      case 'simulation':
        return 5;
      case 'instance_culling':
        return 9;
      case 'field_heatmap':
        return 4;
    }
  }

  private scheduleGpuFlush(): void {
    if (this.gpuFlushing) return;
    this.gpuFlushing = true;
    const tick = () => {
      void this.flushGpuFrameBudget();
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(tick);
    } else {
      setTimeout(tick, 0);
    }
  }

  private async flushGpuFrameBudget(): Promise<void> {
    let spentMs = 0;
    while (this.gpuQueue.length > 0 && (spentMs === 0 || spentMs + this.gpuQueue[0]!.estimatedMs <= this.gpuFrameBudgetMs)) {
      const task = this.gpuQueue.shift()!;
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      await task.run();
      const dt = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      spentMs += Math.max(dt, task.estimatedMs * 0.25);
    }

    this.gpuFlushing = false;
    if (this.gpuQueue.length > 0) {
      this.scheduleGpuFlush();
    }
  }
}
