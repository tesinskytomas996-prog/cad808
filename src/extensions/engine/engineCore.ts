/**
 * Společná integrační vrstva pro specializované enginy nad B-Rep jádrem (KROK 7).
 *
 * Pravidla architektury:
 * - Engine přijímá pouze validovaná data (src/data) a vrací typované výsledky.
 * - Engine NIKDY neimportuje OpenCascade.js přímo — geometrické dotazy jdou přes `EngineKernelPort`.
 * - Změny dat jdou výhradně přes command bus (`EngineCommandBus`); engine nezapisuje do store.
 * - Každý výsledek nese `ResultProvenance` a po změně verze modelu je označen jako zastaralý (`stale`).
 */

export type EngineKind = 'solver' | 'simulation' | 'cam';

export interface EngineCapabilities {
  readonly supportsCancellation: boolean;
  readonly supportsProgress: boolean;
  readonly executionTarget: 'main-thread' | 'web-worker' | 'server-api';
  readonly implemented: boolean;
  readonly supportedOperations: readonly string[];
}

export interface EngineCommand {
  readonly type: string;
  readonly payload: unknown;
  readonly sourceEngineId: string;
  readonly modelVersion: number;
}

/**
 * Jediný povolený kanál pro zápis změn dat z enginů (command bus).
 */
export interface EngineCommandBus {
  dispatch(command: EngineCommand): void;
}

/**
 * Kernel port: jediná cesta, jak smí engine komunikovat s B-Rep jádrem.
 * Žádný engine nevolá OpenCascade.js přímo.
 */
export interface EngineKernelPort {
  applyTransform?(componentId: string, position: readonly [number, number, number], rotationDeg: readonly [number, number, number]): Promise<void>;
  computeVolumeMm3?(componentId: string): Promise<number>;
  computeSurfaceAreaMm2?(componentId: string): Promise<number>;
  computeBooleanIntersectionVolumeMm3?(componentIdA: string, componentIdB: string): Promise<number>;
  recomputeJointCut?(componentId: string, angleDeg: number, end: 'start' | 'end'): Promise<{ readonly lengthMm: number }>;
}

export interface EngineRunContext {
  readonly signal: AbortSignal;
  readonly reportProgress: (percent: number, message: string) => void;
  readonly kernel?: EngineKernelPort;
  readonly commandBus?: EngineCommandBus;
}

export interface ResultProvenance {
  readonly modelVersion: number;
  readonly engineId: string;
  readonly engineVersion: string;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly containsApproximateCrossSection: boolean;
  readonly createdAtIso: string;
  readonly stale: boolean;
}

export interface EngineJobInput<TInput> {
  readonly jobId: string;
  readonly modelVersion: number;
  readonly containsApproximateCrossSection: boolean;
  readonly parameters: Readonly<Record<string, unknown>>;
  readonly payload: TInput;
}

export interface EngineRunOutput<TResult> {
  readonly ok: boolean;
  readonly data?: TResult;
  readonly error?: string;
  readonly provenance: ResultProvenance;
}

export interface Engine<TInput = unknown, TResult = unknown> {
  readonly id: string;
  readonly version: string;
  readonly kind: EngineKind;
  readonly label: string;
  readonly capabilities: EngineCapabilities;
  run(job: EngineJobInput<TInput>, ctx: EngineRunContext): Promise<{
    readonly ok: boolean;
    readonly data?: TResult;
    readonly error?: string;
  }>;
}

/**
 * Registr specializovaných enginů s kontrolou duplicitního ID.
 */
export class EngineRegistry {
  private readonly engines = new Map<string, Engine<unknown, unknown>>();

  register<TInput, TResult>(engine: Engine<TInput, TResult>): this {
    if (this.engines.has(engine.id)) {
      throw new Error(`Engine s ID "${engine.id}" je již registrován.`);
    }
    this.engines.set(engine.id, engine as Engine<unknown, unknown>);
    return this;
  }

  get<TInput = unknown, TResult = unknown>(id: string): Engine<TInput, TResult> | undefined {
    return this.engines.get(id) as Engine<TInput, TResult> | undefined;
  }

  list(): readonly Engine<unknown, unknown>[] {
    return [...this.engines.values()];
  }

  listByKind(kind: EngineKind): readonly Engine<unknown, unknown>[] {
    return [...this.engines.values()].filter((e) => e.kind === kind);
  }
}

export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface EngineJobRecord<TResult = unknown> {
  readonly jobId: string;
  readonly engineId: string;
  readonly engineVersion: string;
  readonly modelVersion: number;
  readonly cacheKey: string;
  status: JobStatus;
  progress: number;
  progressMessage: string;
  result?: EngineRunOutput<TResult>;
  error?: string;
  readonly abortController: AbortController;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function buildEngineCacheKey(
  engineId: string,
  engineVersion: string,
  modelVersion: number,
  parameters: Readonly<Record<string, unknown>>,
): string {
  return `${engineId}@${engineVersion}|m=${modelVersion}|p=${stableStringify(parameters)}`;
}

/**
 * Označí všechny výsledky z předchozích verzí modelu jako zastaralé (`stale: true`).
 */
export function markProvenanceStale<TResult>(
  output: EngineRunOutput<TResult>,
  currentModelVersion: number,
): EngineRunOutput<TResult> {
  if (output.provenance.modelVersion === currentModelVersion) {
    return output;
  }
  return {
    ...output,
    provenance: {
      ...output.provenance,
      stale: true,
    },
  };
}

/**
 * Správce fronty úloh (jobs) s verzovanou cache, progress hlášením a zrušením.
 */
export class EngineJobRunner {
  private readonly registry: EngineRegistry;
  private readonly kernel?: EngineKernelPort;
  private readonly commandBus?: EngineCommandBus;
  private readonly jobs = new Map<string, EngineJobRecord<unknown>>();
  private readonly cache = new Map<string, EngineRunOutput<unknown>>();
  private currentModelVersion = 1;
  private nextSeq = 1;

  constructor(
    registry: EngineRegistry,
    options?: {
      readonly kernel?: EngineKernelPort;
      readonly commandBus?: EngineCommandBus;
    },
  ) {
    this.registry = registry;
    this.kernel = options?.kernel;
    this.commandBus = options?.commandBus;
  }

  getModelVersion(): number {
    return this.currentModelVersion;
  }

  /**
   * Při změně modelu zvýší verzi a všechny dříve uložené výsledky označí jako `stale`.
   */
  notifyModelChanged(nextModelVersion: number): void {
    this.currentModelVersion = nextModelVersion;
    for (const [key, entry] of this.cache.entries()) {
      this.cache.set(key, markProvenanceStale(entry, nextModelVersion));
    }
    for (const job of this.jobs.values()) {
      if (job.result) {
        job.result = markProvenanceStale(job.result, nextModelVersion);
      }
    }
  }

  cancel(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job || job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled') {
      return false;
    }
    job.abortController.abort();
    job.status = 'cancelled';
    job.progressMessage = 'Úloha byla zrušena uživatelem.';
    return true;
  }

  getJob<TResult = unknown>(jobId: string): EngineJobRecord<TResult> | undefined {
    return this.jobs.get(jobId) as EngineJobRecord<TResult> | undefined;
  }

  listJobs(): readonly EngineJobRecord<unknown>[] {
    return [...this.jobs.values()];
  }

  getCachedResults<TResult = unknown>(): readonly EngineRunOutput<TResult>[] {
    return [...this.cache.values()] as EngineRunOutput<TResult>[];
  }

  /**
   * Zařadí a provede úlohu. Pokud existuje čerstvý záznam ve verzované cache, vrátí ho okamžitě.
   */
  async enqueueAndRun<TInput, TResult>(
    engineId: string,
    request: {
      readonly modelVersion: number;
      readonly containsApproximateCrossSection: boolean;
      readonly parameters: Readonly<Record<string, unknown>>;
      readonly payload: TInput;
      readonly bypassCache?: boolean;
    },
  ): Promise<{ readonly jobId: string; readonly fromCache: boolean; readonly output: EngineRunOutput<TResult> }> {
    const engine = this.registry.get<TInput, TResult>(engineId);
    if (!engine) {
      throw new Error(`Engine "${engineId}" není registrován.`);
    }

    const jobId = `job-${this.nextSeq++}`;
    const cacheKey = buildEngineCacheKey(
      engine.id,
      engine.version,
      request.modelVersion,
      request.parameters,
    );

    const abortController = new AbortController();
    const record: EngineJobRecord<TResult> = {
      jobId,
      engineId: engine.id,
      engineVersion: engine.version,
      modelVersion: request.modelVersion,
      cacheKey,
      status: 'queued',
      progress: 0,
      progressMessage: 'Čeká ve frontě…',
      abortController,
    };
    this.jobs.set(jobId, record as EngineJobRecord<unknown>);

    // Verzovaná cache
    if (!request.bypassCache) {
      const cached = this.cache.get(cacheKey) as EngineRunOutput<TResult> | undefined;
      if (cached) {
        const refreshed = markProvenanceStale(cached, this.currentModelVersion);
        record.status = 'completed';
        record.progress = 100;
        record.progressMessage = 'Načteno z verzované cache.';
        record.result = refreshed;
        return { jobId, fromCache: true, output: refreshed };
      }
    }

    record.status = 'running';
    record.progress = 5;
    record.progressMessage = `Spuštěn engine ${engine.id} v${engine.version}…`;

    const provenanceBase: ResultProvenance = {
      modelVersion: request.modelVersion,
      engineId: engine.id,
      engineVersion: engine.version,
      parameters: request.parameters,
      containsApproximateCrossSection: request.containsApproximateCrossSection,
      createdAtIso: new Date().toISOString(),
      stale: request.modelVersion !== this.currentModelVersion,
    };

    try {
      const raw = await engine.run(
        {
          jobId,
          modelVersion: request.modelVersion,
          containsApproximateCrossSection: request.containsApproximateCrossSection,
          parameters: request.parameters,
          payload: request.payload,
        },
        {
          signal: abortController.signal,
          reportProgress: (percent, message) => {
            if (abortController.signal.aborted) return;
            record.progress = Math.max(0, Math.min(100, Math.round(percent)));
            record.progressMessage = message;
          },
          kernel: this.kernel,
          commandBus: this.commandBus,
        },
      );

      if (abortController.signal.aborted) {
        const cancelledOut: EngineRunOutput<TResult> = {
          ok: false,
          error: 'Úloha byla zrušena.',
          provenance: provenanceBase,
        };
        record.status = 'cancelled';
        record.result = cancelledOut;
        record.error = cancelledOut.error;
        return { jobId, fromCache: false, output: cancelledOut };
      }

      const output: EngineRunOutput<TResult> = {
        ok: raw.ok,
        data: raw.data,
        error: raw.error,
        provenance: provenanceBase,
      };
      record.result = output;

      if (raw.ok) {
        record.status = 'completed';
        record.progress = 100;
        record.progressMessage = 'Dokončeno.';
        this.cache.set(cacheKey, output as EngineRunOutput<unknown>);
      } else {
        record.status = 'failed';
        record.error = raw.error;
        record.progressMessage = raw.error ?? 'Výpočet selhal.';
      }
      return { jobId, fromCache: false, output };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const output: EngineRunOutput<TResult> = {
        ok: false,
        error: message,
        provenance: provenanceBase,
      };
      record.status = abortController.signal.aborted ? 'cancelled' : 'failed';
      record.error = message;
      record.result = output;
      record.progressMessage = message;
      return { jobId, fromCache: false, output };
    }
  }
}
