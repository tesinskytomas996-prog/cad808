import type { ProfileGeometryInput } from '../data/cortizo';
import type { ResolvedCadDocument } from '../data/schema';
import type {
  KernelBuildOptions,
  KernelCapabilities,
  ProfileBuildParams,
  ProfileSceneResult,
} from './kernelInterface';
import type { SceneMeshPacket } from './meshTypes';
import type { KernelRequest, KernelResponse } from './protocol';

interface PendingCall {
  readonly resolve: (response: KernelResponse) => void;
  readonly reject: (error: Error) => void;
}

/**
 * Tenký klient hlavního vlákna pro komunikaci s src/kernel/kernel.worker.ts.
 * Neobsahuje žádnou geometrickou logiku ani přímé volání OpenCascade.js.
 */
export class CadKernelClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private readonly pending = new Map<number, PendingCall>();
  private initializedCapabilities: KernelCapabilities | null = null;

  get capabilities(): KernelCapabilities | null {
    return this.initializedCapabilities;
  }

  async init(): Promise<KernelCapabilities> {
    if (this.initializedCapabilities) {
      return this.initializedCapabilities;
    }

    const worker = this.ensureWorker();
    const requestId = this.nextRequestId++;
    const response = await this.sendRequest(worker, { kind: 'init', requestId });

    if (response.kind !== 'ready') {
      throw new Error('Kernel worker nevrátil očekávanou zprávu ready.');
    }
    this.initializedCapabilities = response.capabilities;
    return response.capabilities;
  }

  async buildScene(
    document: ResolvedCadDocument,
    options?: KernelBuildOptions,
  ): Promise<SceneMeshPacket> {
    await this.init();
    const worker = this.ensureWorker();
    const requestId = this.nextRequestId++;
    const response = await this.sendRequest(worker, {
      kind: 'build',
      requestId,
      document,
      options,
    });

    if (response.kind !== 'mesh') {
      throw new Error('Kernel worker nevrátil očekávanou síť.');
    }
    return response.scene;
  }

  async buildProfileScene(
    input: ProfileGeometryInput,
    params: ProfileBuildParams,
  ): Promise<ProfileSceneResult> {
    await this.init();
    const worker = this.ensureWorker();
    const requestId = this.nextRequestId++;
    const response = await this.sendRequest(worker, {
      kind: 'build-profile',
      requestId,
      input,
      params,
    });

    if (response.kind !== 'profile-mesh') {
      throw new Error('Kernel worker nevrátil očekávanou síť profilu.');
    }
    return { scene: response.scene, metadata: response.metadata };
  }

  async exportStep(document: ResolvedCadDocument): Promise<string> {
    await this.init();
    const worker = this.ensureWorker();
    const requestId = this.nextRequestId++;
    const response = await this.sendRequest(worker, {
      kind: 'export-step',
      requestId,
      document,
    });
    if (response.kind !== 'text-export') {
      throw new Error('Kernel worker nevrátil STEP obsah.');
    }
    return response.content;
  }

  async importStep(stepContent: string, name?: string): Promise<SceneMeshPacket> {
    await this.init();
    const worker = this.ensureWorker();
    const requestId = this.nextRequestId++;
    const response = await this.sendRequest(worker, {
      kind: 'import-step',
      requestId,
      stepContent,
      name,
    });
    if (response.kind !== 'mesh') {
      throw new Error('Kernel worker nevrátil importovanou STEP síť.');
    }
    return response.scene;
  }

  async exportIges(document: ResolvedCadDocument): Promise<string> {
    await this.init();
    const worker = this.ensureWorker();
    const requestId = this.nextRequestId++;
    const response = await this.sendRequest(worker, {
      kind: 'export-iges',
      requestId,
      document,
    });
    if (response.kind !== 'text-export') {
      throw new Error('Kernel worker nevrátil IGES obsah.');
    }
    return response.content;
  }

  dispose(): void {
    if (!this.worker) {
      return;
    }
    for (const [, pending] of this.pending) {
      pending.reject(new Error('Kernel worker byl ukončen.'));
    }
    this.pending.clear();
    this.worker.terminate();
    this.worker = null;
    this.initializedCapabilities = null;
  }

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./kernel.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.addEventListener('message', this.handleMessage);
      this.worker.addEventListener('error', this.handleError);
    }
    return this.worker;
  }

  private sendRequest(worker: Worker, request: KernelRequest): Promise<KernelResponse> {
    return new Promise<KernelResponse>((resolve, reject) => {
      this.pending.set(request.requestId, { resolve, reject });
      worker.postMessage(request);
    });
  }

  private readonly handleMessage = (event: MessageEvent<KernelResponse>): void => {
    const response = event.data;
    const entry = this.pending.get(response.requestId);
    if (!entry) {
      return;
    }
    this.pending.delete(response.requestId);

    if (response.kind === 'error') {
      entry.reject(new Error(response.message));
      return;
    }
    entry.resolve(response);
  };

  private readonly handleError = (event: ErrorEvent): void => {
    const message = event.message || 'Neočekávaná chyba Web Workeru jádra';
    for (const [, pending] of this.pending) {
      pending.reject(new Error(message));
    }
    this.pending.clear();
  };
}
