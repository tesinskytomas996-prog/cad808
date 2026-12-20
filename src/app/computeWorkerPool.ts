/**
 * Paralelní výpočetní pipeline s omezeným worker poolem pro meshing, boolean operace
 * a validaci tolerancí tak, aby náročné úlohy neblokovaly hlavní vlákno UI.
 */

export type ComputeTaskKind = 'meshing' | 'boolean' | 'tolerance' | 'custom';

export interface ComputeTaskSpec<TPayload, TResult> {
  readonly id: string;
  readonly kind: ComputeTaskKind;
  readonly priority?: number; // vyšší číslo = vyšší priorita
  readonly payload: TPayload;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly execute: (payload: TPayload, signal: AbortSignal) => Promise<TResult> | TResult;
}

export interface ComputePoolStats {
  readonly maxConcurrency: number;
  readonly activeWorkers: number;
  readonly queuedCount: number;
  readonly completedCount: number;
  readonly cancelledCount: number;
  readonly failedCount: number;
  readonly avgDurationMs: number;
}

interface InternalQueuedTask {
  readonly id: string;
  readonly kind: ComputeTaskKind;
  readonly priority: number;
  readonly controller: AbortController;
  readonly timeoutMs: number;
  readonly run: () => Promise<void>;
  readonly reject: (err: Error) => void;
  readonly enqueuedSeq: number;
}

export class ParallelComputeWorkerPool {
  private readonly maxConcurrency: number;
  private readonly queue: InternalQueuedTask[] = [];
  private activeWorkers = 0;
  private completedCount = 0;
  private cancelledCount = 0;
  private failedCount = 0;
  private totalDurationMs = 0;
  private seq = 0;
  private pumpScheduled = false;

  constructor(maxConcurrency = 4) {
    this.maxConcurrency = Math.max(1, Math.min(16, Math.round(maxConcurrency)));
  }

  submit<TPayload, TResult>(spec: ComputeTaskSpec<TPayload, TResult>): Promise<TResult> {
    if (spec.signal?.aborted) {
      this.cancelledCount += 1;
      return Promise.reject(new Error(`Úloha "${spec.id}" byla zrušena před spuštěním.`));
    }

    const controller = new AbortController();
    const timeoutMs = spec.timeoutMs ?? 15000;
    const priority = spec.priority ?? (spec.kind === 'tolerance' ? 10 : spec.kind === 'meshing' ? 5 : 3);

    return new Promise<TResult>((resolve, reject) => {
      const onExternalAbort = () => {
        controller.abort();
        const idx = this.queue.findIndex((t) => t.id === spec.id && t.controller === controller);
        if (idx >= 0) {
          this.queue.splice(idx, 1);
          this.cancelledCount += 1;
          reject(new Error(`Úloha "${spec.id}" byla zrušena.`));
        }
      };
      spec.signal?.addEventListener('abort', onExternalAbort, { once: true });

      const task: InternalQueuedTask = {
        id: spec.id,
        kind: spec.kind,
        priority,
        controller,
        timeoutMs,
        enqueuedSeq: ++this.seq,
        reject: (err) => {
          spec.signal?.removeEventListener('abort', onExternalAbort);
          reject(err);
        },
        run: async () => {
          const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
          let timer: ReturnType<typeof setTimeout> | null = null;

          try {
            // Oddělení od hlavního vlákna (další tick plánovače)
            await new Promise<void>((r) => setTimeout(r, 0));
            if (controller.signal.aborted) {
              this.cancelledCount += 1;
              reject(new Error(`Úloha "${spec.id}" byla zrušena.`));
              return;
            }

            const result = await new Promise<TResult>((res, rej) => {
              timer = setTimeout(() => {
                controller.abort();
                rej(new Error(`Vypršel časový limit (${timeoutMs} ms) u úlohy "${spec.id}".`));
              }, timeoutMs);

              Promise.resolve(spec.execute(spec.payload, controller.signal)).then(res, rej);
            });

            if (controller.signal.aborted) {
              this.cancelledCount += 1;
              reject(new Error(`Úloha "${spec.id}" byla zrušena během běhu.`));
              return;
            }

            const duration = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt;
            this.totalDurationMs += duration;
            this.completedCount += 1;
            resolve(result);
          } catch (err) {
            if (controller.signal.aborted) {
              this.cancelledCount += 1;
            } else {
              this.failedCount += 1;
            }
            reject(err instanceof Error ? err : new Error(String(err)));
          } finally {
            if (timer !== null) clearTimeout(timer);
            spec.signal?.removeEventListener('abort', onExternalAbort);
          }
        },
      };

      // Vložíme podle priority (vyšší priorita dříve, při shodě FIFO)
      this.queue.push(task);
      this.queue.sort((a, b) =>
        b.priority !== a.priority ? b.priority - a.priority : a.enqueuedSeq - b.enqueuedSeq,
      );
      this.schedulePump();
    });
  }

  submitBatch<TPayload, TResult>(
    specs: readonly ComputeTaskSpec<TPayload, TResult>[],
  ): Promise<readonly TResult[]> {
    return Promise.all(specs.map((spec) => this.submit(spec)));
  }

  cancelAll(): number {
    const cancelled = this.queue.length;
    while (this.queue.length > 0) {
      const task = this.queue.shift()!;
      task.controller.abort();
      this.cancelledCount += 1;
      task.reject(new Error(`Úloha "${task.id}" byla hromadně zrušena.`));
    }
    return cancelled;
  }

  getStats(): ComputePoolStats {
    return {
      maxConcurrency: this.maxConcurrency,
      activeWorkers: this.activeWorkers,
      queuedCount: this.queue.length,
      completedCount: this.completedCount,
      cancelledCount: this.cancelledCount,
      failedCount: this.failedCount,
      avgDurationMs:
        this.completedCount > 0
          ? Math.round((this.totalDurationMs / this.completedCount) * 100) / 100
          : 0,
    };
  }

  private schedulePump(): void {
    if (this.pumpScheduled) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      this.pump();
    });
  }

  private pump(): void {
    while (this.activeWorkers < this.maxConcurrency && this.queue.length > 0) {
      const next = this.queue.shift()!;
      this.activeWorkers += 1;
      void next.run().finally(() => {
        this.activeWorkers -= 1;
        this.schedulePump();
      });
    }
  }
}
