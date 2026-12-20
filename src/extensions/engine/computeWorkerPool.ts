import {
  executeComputeTaskOnWorkerCore,
  type CamToolpathPostWorkerOutput,
  type CamToolpathPostWorkerPayload,
  type ComputeWorkerRequest,
  type ComputeWorkerResponse,
  type ComputeWorkerTaskPayload,
  type MkpBeamPreviewWorkerPayload,
  type MkpProfileFemWorkerPayload,
} from './computeProtocol';
import type { ProfileFemAnalysisResult } from '../manufacturing/profilePhysicsFem';
import type { AnalyticalBeamResult } from '../simulation/analyticalBeam';

/**
 * Vláknově bezpečná prioritní fronta úloh (`ThreadSafeTaskQueue`),
 * atomický bez-zámkový dispečer sdíleného stavu (`AtomicSharedStateDispatcher`)
 * s podporou `SharedArrayBuffer` / `Atomics` a vícevláknový `ComputeWorkerPool`
 * pro izolovanou exekuci MKP simulací a CAM výpočtů mimo hlavní UI vlákno.
 */

export type TaskPriority = 'high' | 'normal' | 'low';

export interface QueuedComputeTask<TPayload = ComputeWorkerTaskPayload> {
  readonly taskId: string;
  readonly sequence: number;
  readonly priority: TaskPriority;
  readonly payload: TPayload;
  readonly signal?: AbortSignal;
  readonly enqueuedAtMs: number;
}

const PRIORITY_RANK: Readonly<Record<TaskPriority, number>> = {
  high: 0,
  normal: 1,
  low: 2,
};

/**
 * Vláknově bezpečná deterministická fronta úloh s podporou priorit,
 * sekvenčního číslování a zrušení přes AbortSignal bez zablokování hlavního vlákna.
 */
export class ThreadSafeTaskQueue<TPayload = ComputeWorkerTaskPayload> {
  private readonly items: QueuedComputeTask<TPayload>[] = [];
  private seq = 0;

  enqueue(
    payload: TPayload,
    options?: {
      readonly taskId?: string;
      readonly priority?: TaskPriority;
      readonly signal?: AbortSignal;
    },
  ): QueuedComputeTask<TPayload> {
    if (options?.signal?.aborted) {
      throw new Error('Úloha byla zrušena ještě před zařazením do fronty worker poolu.');
    }
    this.seq += 1;
    const task: QueuedComputeTask<TPayload> = {
      taskId: options?.taskId ?? `wtask-${String(this.seq).padStart(5, '0')}`,
      sequence: this.seq,
      priority: options?.priority ?? 'normal',
      payload,
      signal: options?.signal,
      enqueuedAtMs: Date.now(),
    };
    this.items.push(task);
    this.items.sort((a, b) => {
      const pr = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
      return pr !== 0 ? pr : a.sequence - b.sequence;
    });
    return task;
  }

  dequeue(): QueuedComputeTask<TPayload> | undefined {
    while (this.items.length > 0) {
      const next = this.items.shift()!;
      if (next.signal?.aborted) {
        continue;
      }
      return next;
    }
    return undefined;
  }

  cancel(taskId: string): boolean {
    const idx = this.items.findIndex((t) => t.taskId === taskId);
    if (idx < 0) return false;
    this.items.splice(idx, 1);
    return true;
  }

  clear(): void {
    this.items.length = 0;
  }

  size(): number {
    return this.items.length;
  }

  snapshot(): readonly QueuedComputeTask<TPayload>[] {
    return [...this.items];
  }
}

export interface AtomicStateEnvelope<TState> {
  readonly epoch: number;
  readonly revisionTag: string;
  readonly state: TState;
  readonly lastSource: string;
  readonly atomicsFenceCount: number;
}

/**
 * Atomický dispečer pro bezpečné předávání datového stavu mezi worker poolem
 * a hlavním vláknem UI pomocí Compare-And-Swap (CAS) nad neměnnými snímky a
 * hardwarových `Atomics` operací nad `SharedArrayBuffer` (pokud je COOP/COEP aktivní).
 */
export class AtomicSharedStateDispatcher<TState> {
  private envelope: AtomicStateEnvelope<TState>;
  private readonly sharedFenceView: Int32Array | null;
  private readonly listeners = new Set<(env: AtomicStateEnvelope<TState>) => void>();

  constructor(initialState: TState) {
    if (typeof SharedArrayBuffer !== 'undefined' && typeof Atomics !== 'undefined') {
      const sab = new SharedArrayBuffer(16);
      this.sharedFenceView = new Int32Array(sab);
      Atomics.store(this.sharedFenceView, 0, 1);
    } else {
      this.sharedFenceView = null;
    }
    this.envelope = {
      epoch: 1,
      revisionTag: 'epoch-00001',
      state: initialState,
      lastSource: 'init',
      atomicsFenceCount: this.sharedFenceView ? Atomics.load(this.sharedFenceView, 0) : 1,
    };
  }

  getSnapshot(): AtomicStateEnvelope<TState> {
    return this.envelope;
  }

  subscribe(listener: (env: AtomicStateEnvelope<TState>) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private bumpAtomicsFence(): number {
    if (this.sharedFenceView && typeof Atomics !== 'undefined') {
      return Atomics.add(this.sharedFenceView, 0, 1) + 1;
    }
    return this.envelope.atomicsFenceCount + 1;
  }

  /**
   * Compare-And-Swap (CAS): zapíše nový stav pouze pokud se aktuální `epoch`
   * shoduje s očekávanou verzí `expectedEpoch` (ochrana před souběžným přepisem).
   */
  compareAndSwap(
    expectedEpoch: number,
    updater: (current: TState) => TState,
    source = 'worker-pool',
  ): {
    readonly committed: boolean;
    readonly envelope: AtomicStateEnvelope<TState>;
  } {
    if (this.envelope.epoch !== expectedEpoch) {
      return { committed: false, envelope: this.envelope };
    }
    const nextEpoch = this.envelope.epoch + 1;
    const fence = this.bumpAtomicsFence();
    const nextEnv: AtomicStateEnvelope<TState> = {
      epoch: nextEpoch,
      revisionTag: `epoch-${String(nextEpoch).padStart(5, '0')}`,
      state: updater(this.envelope.state),
      lastSource: source,
      atomicsFenceCount: fence,
    };
    this.envelope = nextEnv;
    for (const listener of this.listeners) {
      listener(nextEnv);
    }
    return { committed: true, envelope: nextEnv };
  }

  /**
   * Bez-zámková atomická aktualizace stavu z dokončených worker úloh.
   */
  dispatchAtomic(updater: (current: TState) => TState, source = 'worker-pool'): AtomicStateEnvelope<TState> {
    const res = this.compareAndSwap(this.envelope.epoch, updater, source);
    return res.envelope;
  }
}

export interface WorkerPortAdapter {
  postMessage(message: ComputeWorkerRequest): void;
  addMessageListener(handler: (response: ComputeWorkerResponse) => void): void;
  addErrorListener(handler: (error: Error) => void): void;
  terminate(): void;
}

export interface WorkerPoolRuntimeState {
  readonly activeWorkers: number;
  readonly queuedTasks: number;
  readonly completedTasks: number;
  readonly failedTasks: number;
  readonly totalComputeDurationMs: number;
  readonly lastCompletedTaskId: string | null;
  readonly lastTaskKind: ComputeWorkerTaskPayload['kind'] | null;
}

export interface ComputeWorkerPoolStats extends WorkerPoolRuntimeState {
  readonly poolSize: number;
  readonly mode: 'web-worker-threads' | 'isolated-async-fallback';
  readonly atomicEpoch: number;
}

interface WorkerSlot {
  readonly slotIndex: number;
  readonly adapter: WorkerPortAdapter | null;
  busy: boolean;
  activeTaskId: string | null;
}

interface PendingTaskCallbacks {
  readonly resolve: (res: ComputeWorkerResponse) => void;
  readonly reject: (err: Error) => void;
}

function createDefaultBrowserWorkerAdapter(): WorkerPortAdapter | null {
  if (typeof Worker === 'undefined') {
    return null;
  }
  const worker = new Worker(new URL('./compute.worker.ts', import.meta.url), {
    type: 'module',
  });
  return {
    postMessage: (msg) => worker.postMessage(msg),
    addMessageListener: (cb) => {
      worker.addEventListener('message', (evt: MessageEvent<ComputeWorkerResponse>) => cb(evt.data));
    },
    addErrorListener: (cb) => {
      worker.addEventListener('error', (evt) =>
        cb(new Error(evt.message || 'Chyba ve výpočetním Web Worker vlákně.')),
      );
    },
    terminate: () => worker.terminate(),
  };
}

/**
 * Worker Pool (`ComputeWorkerPool`) izolující těžké MKP simulace a generování
 * CAM drah do vyhrazených vláken Web Workerů přes vláknově bezpečnou frontu
 * a atomický dispečer sdíleného stavu bez blokování hlavního UI vlákna.
 */
export class ComputeWorkerPool {
  readonly queue = new ThreadSafeTaskQueue<ComputeWorkerTaskPayload>();
  readonly stateDispatcher = new AtomicSharedStateDispatcher<WorkerPoolRuntimeState>({
    activeWorkers: 0,
    queuedTasks: 0,
    completedTasks: 0,
    failedTasks: 0,
    totalComputeDurationMs: 0,
    lastCompletedTaskId: null,
    lastTaskKind: null,
  });

  private readonly slots: WorkerSlot[] = [];
  private readonly pending = new Map<string, PendingTaskCallbacks>();
  private readonly mode: 'web-worker-threads' | 'isolated-async-fallback';
  private disposed = false;

  constructor(options?: {
    readonly poolSize?: number;
    readonly workerFactory?: (slotIndex: number) => WorkerPortAdapter | null;
  }) {
    const requestedSize = Math.max(1, Math.min(8, options?.poolSize ?? 2));
    const factory = options?.workerFactory ?? createDefaultBrowserWorkerAdapter;
    let hasRealWorkers = false;

    for (let i = 0; i < requestedSize; i += 1) {
      let adapter: WorkerPortAdapter | null = null;
      try {
        adapter = factory(i);
      } catch {
        adapter = null;
      }
      if (adapter) {
        hasRealWorkers = true;
        adapter.addMessageListener((res) => this.handleWorkerComplete(i, res));
        adapter.addErrorListener((err) => this.handleSlotError(i, err));
      }
      this.slots.push({
        slotIndex: i,
        adapter,
        busy: false,
        activeTaskId: null,
      });
    }

    this.mode = hasRealWorkers ? 'web-worker-threads' : 'isolated-async-fallback';
  }

  getStats(): ComputeWorkerPoolStats {
    const env = this.stateDispatcher.getSnapshot();
    return {
      ...env.state,
      poolSize: this.slots.length,
      mode: this.mode,
      atomicEpoch: env.epoch,
    };
  }

  submitTask(
    payload: ComputeWorkerTaskPayload,
    options?: {
      readonly taskId?: string;
      readonly priority?: TaskPriority;
      readonly signal?: AbortSignal;
    },
  ): Promise<ComputeWorkerResponse> {
    if (this.disposed) {
      return Promise.reject(new Error('ComputeWorkerPool již byl ukončen.'));
    }

    const queued = this.queue.enqueue(payload, options);
    this.stateDispatcher.dispatchAtomic(
      (s) => ({
        ...s,
        queuedTasks: this.queue.size(),
      }),
      'enqueue',
    );

    return new Promise<ComputeWorkerResponse>((resolve, reject) => {
      this.pending.set(queued.taskId, { resolve, reject });

      if (options?.signal) {
        options.signal.addEventListener(
          'abort',
          () => {
            this.queue.cancel(queued.taskId);
            const p = this.pending.get(queued.taskId);
            if (p) {
              this.pending.delete(queued.taskId);
              p.reject(new Error(`Výpočetní úloha "${queued.taskId}" byla zrušena.`));
            }
          },
          { once: true },
        );
      }

      this.pumpQueue();
    });
  }

  async runMkpSimulation(
    payload: MkpBeamPreviewWorkerPayload | MkpProfileFemWorkerPayload,
    options?: { readonly priority?: TaskPriority; readonly signal?: AbortSignal },
  ): Promise<{
    readonly response: ComputeWorkerResponse;
    readonly result: AnalyticalBeamResult | ProfileFemAnalysisResult;
  }> {
    const response = await this.submitTask(payload, options);
    if (!response.ok || !response.data) {
      throw new Error(response.error ?? 'MKP simulace ve worker poolu selhala.');
    }
    if (response.data.kind === 'mkp-beam-preview' || response.data.kind === 'mkp-profile-fem') {
      return { response, result: response.data.result };
    }
    throw new Error('Neočekávaný typ odpovědi z MKP workeru.');
  }

  async runCamGeneration(
    payload: CamToolpathPostWorkerPayload,
    options?: { readonly priority?: TaskPriority; readonly signal?: AbortSignal },
  ): Promise<{
    readonly response: ComputeWorkerResponse;
    readonly result: CamToolpathPostWorkerOutput;
  }> {
    const response = await this.submitTask(payload, options);
    if (!response.ok || !response.data || response.data.kind !== 'cam-toolpath-post') {
      throw new Error(response.error ?? 'CAM generování ve worker poolu selhalo.');
    }
    return { response, result: response.data.result };
  }

  private pumpQueue(): void {
    if (this.disposed) return;

    for (const slot of this.slots) {
      if (slot.busy) continue;
      const task = this.queue.dequeue();
      if (!task) break;

      slot.busy = true;
      slot.activeTaskId = task.taskId;
      this.syncActiveCounts();

      const req: ComputeWorkerRequest = {
        taskId: task.taskId,
        workerSlot: slot.slotIndex,
        sequence: task.sequence,
        payload: task.payload,
      };

      if (slot.adapter) {
        slot.adapter.postMessage(req);
      } else {
        // Izolované asynchronní spuštění mimo synchronní smyčku v prostředí bez DOM Workerů
        queueMicrotask(() => {
          void executeComputeTaskOnWorkerCore(req, false).then((res) => {
            this.handleWorkerComplete(slot.slotIndex, res);
          });
        });
      }
    }
  }

  private syncActiveCounts(): void {
    const activeCount = this.slots.filter((s) => s.busy).length;
    this.stateDispatcher.dispatchAtomic(
      (s) => ({
        ...s,
        activeWorkers: activeCount,
        queuedTasks: this.queue.size(),
      }),
      'pump-queue',
    );
  }

  private handleWorkerComplete(slotIndex: number, response: ComputeWorkerResponse): void {
    const slot = this.slots[slotIndex];
    if (slot) {
      slot.busy = false;
      slot.activeTaskId = null;
    }

    const activeCount = this.slots.filter((s) => s.busy).length;
    this.stateDispatcher.dispatchAtomic(
      (s) => ({
        activeWorkers: activeCount,
        queuedTasks: this.queue.size(),
        completedTasks: response.ok ? s.completedTasks + 1 : s.completedTasks,
        failedTasks: response.ok ? s.failedTasks : s.failedTasks + 1,
        totalComputeDurationMs: Math.round((s.totalComputeDurationMs + response.durationMs) * 100) / 100,
        lastCompletedTaskId: response.taskId,
        lastTaskKind: response.data?.kind ?? s.lastTaskKind,
      }),
      `worker-slot-${slotIndex}`,
    );

    const cb = this.pending.get(response.taskId);
    if (cb) {
      this.pending.delete(response.taskId);
      cb.resolve(response);
    }

    this.pumpQueue();
  }

  private handleSlotError(slotIndex: number, error: Error): void {
    const slot = this.slots[slotIndex];
    const failedTaskId = slot?.activeTaskId;
    if (slot) {
      slot.busy = false;
      slot.activeTaskId = null;
    }
    this.stateDispatcher.dispatchAtomic(
      (s) => ({
        ...s,
        activeWorkers: this.slots.filter((sl) => sl.busy).length,
        queuedTasks: this.queue.size(),
        failedTasks: s.failedTasks + 1,
      }),
      `worker-error-${slotIndex}`,
    );
    if (failedTaskId) {
      const cb = this.pending.get(failedTaskId);
      if (cb) {
        this.pending.delete(failedTaskId);
        cb.reject(error);
      }
    }
    this.pumpQueue();
  }

  dispose(): void {
    this.disposed = true;
    this.queue.clear();
    for (const slot of this.slots) {
      slot.adapter?.terminate();
      slot.busy = false;
      slot.activeTaskId = null;
    }
    for (const [id, cb] of this.pending.entries()) {
      cb.reject(new Error(`Worker pool byl ukončen před dokončením úlohy "${id}".`));
      this.pending.delete(id);
    }
  }
}

let sharedPool: ComputeWorkerPool | null = null;

export function getSharedComputeWorkerPool(): ComputeWorkerPool {
  if (!sharedPool) {
    const concurrency =
      typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
        ? Math.max(2, Math.min(4, navigator.hardwareConcurrency))
        : 2;
    sharedPool = new ComputeWorkerPool({ poolSize: concurrency });
  }
  return sharedPool;
}

export function resetSharedComputeWorkerPool(): void {
  if (sharedPool) {
    sharedPool.dispose();
    sharedPool = null;
  }
}
