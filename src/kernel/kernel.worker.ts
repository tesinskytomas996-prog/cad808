import { OcctKernel } from './backends/opencascade/occtKernel';
import {
  collectMeshTransferables,
  type KernelRequest,
  type KernelResponse,
} from './protocol';

/**
 * Web Worker pro geometrické jádro OpenCascade.js (WASM).
 * Veškeré B-Rep operace, tessellace i STEP/IGES převody běží mimo hlavní vlákno.
 */
const kernel = new OcctKernel();

function post(response: KernelResponse, transfer?: Transferable[]): void {
  if (transfer && transfer.length > 0) {
    self.postMessage(response, { transfer });
  } else {
    self.postMessage(response);
  }
}

self.addEventListener('message', (event: MessageEvent<KernelRequest>) => {
  const request = event.data;

  void (async () => {
    try {
      switch (request.kind) {
        case 'init': {
          await kernel.init();
          post({
            kind: 'ready',
            requestId: request.requestId,
            capabilities: kernel.capabilities,
          });
          break;
        }
        case 'build': {
          const scene = await kernel.buildScene(request.document, request.options);
          post(
            { kind: 'mesh', requestId: request.requestId, scene },
            collectMeshTransferables(scene),
          );
          break;
        }
        case 'build-profile': {
          const { scene, metadata } = await kernel.buildProfileScene(request.input, request.params);
          post(
            { kind: 'profile-mesh', requestId: request.requestId, scene, metadata },
            collectMeshTransferables(scene),
          );
          break;
        }
        case 'export-step': {
          const content = await kernel.exportStep(request.document);
          post({ kind: 'text-export', requestId: request.requestId, format: 'step', content });
          break;
        }
        case 'import-step': {
          const scene = await kernel.importStep(request.stepContent, request.name);
          post(
            { kind: 'mesh', requestId: request.requestId, scene },
            collectMeshTransferables(scene),
          );
          break;
        }
        case 'export-iges': {
          const content = await kernel.exportIges(request.document);
          post({ kind: 'text-export', requestId: request.requestId, format: 'iges', content });
          break;
        }
        case 'dispose': {
          kernel.dispose();
          post({ kind: 'disposed', requestId: request.requestId });
          break;
        }
      }
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Neočekávaná chyba v OpenCascade.js workeru';
      post({ kind: 'error', requestId: request.requestId, message });
    }
  })();
});
