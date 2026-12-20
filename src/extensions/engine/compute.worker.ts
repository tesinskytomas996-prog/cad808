import {
  collectComputeTransferables,
  executeComputeTaskOnWorkerCore,
  type ComputeWorkerRequest,
  type ComputeWorkerResponse,
} from './computeProtocol';

/**
 * Vyhrazené Web Worker vlákno pro těžké výpočty Cortizo CAD/CAM:
 * - MKP / konečněprvkové simulace průhybu, napětí a teplotního pole,
 * - generování CAM drah nástroje, postprocesing G-kódu a round-trip verifikaci.
 * Zcela izoluje výpočetní zátěž od hlavního vlákna uživatelského rozhraní.
 */

function postToHost(response: ComputeWorkerResponse, transfer: Transferable[]): void {
  if (transfer.length > 0) {
    self.postMessage(response, { transfer });
  } else {
    self.postMessage(response);
  }
}

self.addEventListener('message', (event: MessageEvent<ComputeWorkerRequest>) => {
  const request = event.data;
  void executeComputeTaskOnWorkerCore(request, true).then((response) => {
    const transfer = collectComputeTransferables(response.data);
    postToHost(response, transfer);
  });
});
