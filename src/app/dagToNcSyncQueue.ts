/**
 * Deterministická bezraceová (race-free) synchronizační fronta mezi DAG solverem
 * a generátorem NC/G-kódu. Geometrický evaluátor nikdy nečeká na výpočet drah
 * nástroje a starší zastaralé revize ve frontě jsou automaticky zrušeny (`superseded`),
 * aby publikovaný NC výstup vždy přesně odpovídal nejnovější platné revizi DAG.
 */

export interface DagRevisionPayload<TSnapshot> {
  readonly revisionHash: string;
  readonly snapshot: TSnapshot;
}

export type NcSyncJobStatus = 'completed' | 'superseded' | 'failed';

export interface NcSyncOutcome<TResult> {
  readonly epoch: number;
  readonly revisionHash: string;
  readonly status: NcSyncJobStatus;
  readonly result?: TResult;
  readonly error?: string;
}

export interface DagToNcQueueStats {
  readonly latestEpoch: number;
  readonly completedCount: number;
  readonly supersededCount: number;
  readonly failedCount: number;
  readonly lastCompletedRevisionHash: string | null;
  readonly pendingCount: number;
}

export class DagToNcSyncQueue<TSnapshot, TNcOutput> {
  private readonly generator: (
    snapshot: TSnapshot,
    revisionHash: string,
    signal: AbortSignal,
  ) => Promise<TNcOutput> | TNcOutput;
  private readonly listeners = new Set<(outcome: NcSyncOutcome<TNcOutput>) => void>();

  private latestEpoch = 0;
  private processing = false;
  private activeController: AbortController | null = null;
  private nextQueued: {
    readonly epoch: number;
    readonly revisionHash: string;
    readonly snapshot: TSnapshot;
    readonly resolve: (outcome: NcSyncOutcome<TNcOutput>) => void;
  } | null = null;

  private completedCount = 0;
  private supersededCount = 0;
  private failedCount = 0;
  private lastCompletedRevisionHash: string | null = null;

  constructor(
    generator: (
      snapshot: TSnapshot,
      revisionHash: string,
      signal: AbortSignal,
    ) => Promise<TNcOutput> | TNcOutput,
  ) {
    this.generator = generator;
  }

  subscribe(listener: (outcome: NcSyncOutcome<TNcOutput>) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Okamžitě zařadí novou revizi DAG bez blokování geometrického evaluátoru.
   * Pokud ve frontě čeká starší revize, je deterministicky označena jako `superseded`.
   */
  enqueue(payload: DagRevisionPayload<TSnapshot>): Promise<NcSyncOutcome<TNcOutput>> {
    this.latestEpoch += 1;
    const epoch = this.latestEpoch;

    // Zrušíme případný předchozí čekající položku (coalescing — poslední vyhrává)
    if (this.nextQueued) {
      const stale = this.nextQueued;
      this.supersededCount += 1;
      stale.resolve({
        epoch: stale.epoch,
        revisionHash: stale.revisionHash,
        status: 'superseded',
      });
    }

    // Abortujeme běžící zastaralou úlohu
    if (this.activeController) {
      this.activeController.abort();
    }

    return new Promise<NcSyncOutcome<TNcOutput>>((resolve) => {
      this.nextQueued = {
        epoch,
        revisionHash: payload.revisionHash,
        snapshot: payload.snapshot,
        resolve,
      };
      this.scheduleDrain();
    });
  }

  getStats(): DagToNcQueueStats {
    return {
      latestEpoch: this.latestEpoch,
      completedCount: this.completedCount,
      supersededCount: this.supersededCount,
      failedCount: this.failedCount,
      lastCompletedRevisionHash: this.lastCompletedRevisionHash,
      pendingCount: (this.nextQueued ? 1 : 0) + (this.processing ? 1 : 0),
    };
  }

  private scheduleDrain(): void {
    if (this.processing) return;
    queueMicrotask(() => {
      void this.drainLoop();
    });
  }

  private async drainLoop(): Promise<void> {
    if (this.processing) return;
    this.processing = true;

    try {
      while (this.nextQueued) {
        const job = this.nextQueued;
        this.nextQueued = null;

        if (job.epoch !== this.latestEpoch) {
          this.supersededCount += 1;
          const superseded: NcSyncOutcome<TNcOutput> = {
            epoch: job.epoch,
            revisionHash: job.revisionHash,
            status: 'superseded',
          };
          this.emit(superseded);
          job.resolve(superseded);
          continue;
        }

        const controller = new AbortController();
        this.activeController = controller;

        try {
          const result = await Promise.resolve(
            this.generator(job.snapshot, job.revisionHash, controller.signal),
          );

          if (controller.signal.aborted || job.epoch !== this.latestEpoch) {
            this.supersededCount += 1;
            const outcome: NcSyncOutcome<TNcOutput> = {
              epoch: job.epoch,
              revisionHash: job.revisionHash,
              status: 'superseded',
            };
            this.emit(outcome);
            job.resolve(outcome);
          } else {
            this.completedCount += 1;
            this.lastCompletedRevisionHash = job.revisionHash;
            const outcome: NcSyncOutcome<TNcOutput> = {
              epoch: job.epoch,
              revisionHash: job.revisionHash,
              status: 'completed',
              result,
            };
            this.emit(outcome);
            job.resolve(outcome);
          }
        } catch (err) {
          if (controller.signal.aborted || job.epoch !== this.latestEpoch) {
            this.supersededCount += 1;
            const outcome: NcSyncOutcome<TNcOutput> = {
              epoch: job.epoch,
              revisionHash: job.revisionHash,
              status: 'superseded',
            };
            this.emit(outcome);
            job.resolve(outcome);
          } else {
            this.failedCount += 1;
            const outcome: NcSyncOutcome<TNcOutput> = {
              epoch: job.epoch,
              revisionHash: job.revisionHash,
              status: 'failed',
              error: err instanceof Error ? err.message : String(err),
            };
            this.emit(outcome);
            job.resolve(outcome);
          }
        } finally {
          if (this.activeController === controller) {
            this.activeController = null;
          }
        }
      }
    } finally {
      this.processing = false;
    }
  }

  private emit(outcome: NcSyncOutcome<TNcOutput>): void {
    for (const listener of this.listeners) {
      listener(outcome);
    }
  }
}
