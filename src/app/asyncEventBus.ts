/**
 * Asynchronní sběrnice událostí oddělující hlavní vlákno UI od výpočetního jádra.
 * Všechny zprávy se doručují asynchronně přes frontu (microtask / macrotask),
 * s izolací chyb odběratelů, kontrolou zahlcení (backpressure) a podporou
 * asynchronních dotazů `request()` s timeoutem.
 */

export type EventScheduleMode = 'microtask' | 'macrotask';

export type EventHandler<TPayload = unknown> = (payload: TPayload) => void | Promise<void>;

export interface EventBusOptions {
  readonly scheduleMode?: EventScheduleMode;
  readonly maxQueueSize?: number;
  readonly onError?: (topic: string, error: unknown) => void;
}

interface QueuedMessage {
  readonly topic: string;
  readonly payload: unknown;
  readonly enqueuedAt: number;
}

export interface EventBusStats {
  readonly publishedCount: number;
  readonly deliveredCount: number;
  readonly droppedCount: number;
  readonly errorCount: number;
  readonly pendingCount: number;
  readonly activeSubscriptions: number;
}

export class AsyncEventBus {
  private readonly scheduleMode: EventScheduleMode;
  private readonly maxQueueSize: number;
  private readonly onError?: (topic: string, error: unknown) => void;
  private readonly listeners = new Map<string, Set<EventHandler<unknown>>>();
  private readonly queue: QueuedMessage[] = [];
  private isScheduled = false;
  private isDisposed = false;
  private drainResolvers: Array<() => void> = [];

  private publishedCount = 0;
  private deliveredCount = 0;
  private droppedCount = 0;
  private errorCount = 0;

  constructor(options: EventBusOptions = {}) {
    this.scheduleMode = options.scheduleMode ?? 'macrotask';
    this.maxQueueSize = options.maxQueueSize ?? 500;
    this.onError = options.onError;
  }

  on<TPayload = unknown>(topic: string, handler: EventHandler<TPayload>): () => void {
    if (this.isDisposed) {
      return () => {};
    }
    const set = this.listeners.get(topic) ?? new Set<EventHandler<unknown>>();
    const wrapped = handler as EventHandler<unknown>;
    set.add(wrapped);
    this.listeners.set(topic, set);

    return () => {
      this.off(topic, handler);
    };
  }

  once<TPayload = unknown>(topic: string, handler: EventHandler<TPayload>): () => void {
    const unsubscribe = this.on<TPayload>(topic, async (payload) => {
      unsubscribe();
      await handler(payload);
    });
    return unsubscribe;
  }

  off<TPayload = unknown>(topic: string, handler: EventHandler<TPayload>): void {
    const set = this.listeners.get(topic);
    if (!set) return;
    set.delete(handler as EventHandler<unknown>);
    if (set.size === 0) {
      this.listeners.delete(topic);
    }
  }

  /**
   * Zařadí událost k asynchronnímu doručení — neblokuje volající vlákno UI ani jádra.
   */
  emit<TPayload = unknown>(topic: string, payload: TPayload): boolean {
    if (this.isDisposed) return false;
    if (this.queue.length >= this.maxQueueSize) {
      this.droppedCount += 1;
      return false;
    }
    this.queue.push({ topic, payload, enqueuedAt: Date.now() });
    this.publishedCount += 1;
    this.scheduleDrain();
    return true;
  }

  /**
   * Jednoduchý request/response kanál nad asynchronní sběrnicí s podporou timeoutu a zrušení.
   */
  async request<TReq, TRes>(
    topic: string,
    payload: TReq,
    handlerTopic: string,
    timeoutMs = 5000,
    signal?: AbortSignal,
  ): Promise<TRes> {
    if (signal?.aborted) {
      throw new Error(`Požadavek "${topic}" byl zrušen.`);
    }

    return new Promise<TRes>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        unsub();
        reject(new Error(`Vypršel časový limit (${timeoutMs} ms) pro "${topic}".`));
      }, timeoutMs);

      const onAbort = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsub();
        reject(new Error(`Požadavek "${topic}" byl zrušen.`));
      };

      signal?.addEventListener('abort', onAbort, { once: true });

      const unsub = this.once<TRes>(handlerTopic, (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        resolve(response);
      });

      this.emit(topic, payload);
    });
  }

  /**
   * Vyčká na doručení všech aktuálně zařazených událostí.
   */
  async flush(): Promise<void> {
    if (this.queue.length === 0 && !this.isScheduled) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.drainResolvers.push(resolve);
      this.scheduleDrain();
    });
  }

  getStats(): EventBusStats {
    let activeSubscriptions = 0;
    for (const set of this.listeners.values()) {
      activeSubscriptions += set.size;
    }
    return {
      publishedCount: this.publishedCount,
      deliveredCount: this.deliveredCount,
      droppedCount: this.droppedCount,
      errorCount: this.errorCount,
      pendingCount: this.queue.length,
      activeSubscriptions,
    };
  }

  dispose(): void {
    this.isDisposed = true;
    this.queue.length = 0;
    this.listeners.clear();
    this.isScheduled = false;
    const resolvers = this.drainResolvers.splice(0, this.drainResolvers.length);
    for (const r of resolvers) r();
  }

  private scheduleDrain(): void {
    if (this.isScheduled || this.isDisposed) return;
    this.isScheduled = true;

    const run = () => {
      void this.drainQueue();
    };

    if (this.scheduleMode === 'microtask') {
      queueMicrotask(run);
    } else {
      setTimeout(run, 0);
    }
  }

  private async drainQueue(): Promise<void> {
    while (this.queue.length > 0 && !this.isDisposed) {
      const msg = this.queue.shift()!;
      const handlers = this.listeners.get(msg.topic);
      if (!handlers || handlers.size === 0) continue;

      for (const handler of Array.from(handlers)) {
        try {
          await handler(msg.payload);
          this.deliveredCount += 1;
        } catch (err) {
          this.errorCount += 1;
          this.onError?.(msg.topic, err);
        }
      }
    }

    this.isScheduled = false;
    if (this.queue.length > 0 && !this.isDisposed) {
      this.scheduleDrain();
      return;
    }

    const resolvers = this.drainResolvers.splice(0, this.drainResolvers.length);
    for (const r of resolvers) r();
  }
}
