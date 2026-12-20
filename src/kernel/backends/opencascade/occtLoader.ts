import type { OpenCascadeInstance } from 'opencascade.js';

let cachedPromise: Promise<OpenCascadeInstance> | null = null;

function isNodeRuntime(): boolean {
  return (
    typeof process !== 'undefined' &&
    typeof process.versions === 'object' &&
    typeof process.versions?.node === 'string' &&
    typeof WorkerGlobalScope === 'undefined'
  );
}

/**
 * Lazy singleton loader pro OpenCascade.js.
 * - V prohlížeči / Web Workeru načítá WASM přes Vite ?url asset.
 * - V Node.js (Vitest) používá oficiální entry point opencascade.js/dist/node.js.
 */
export function loadOpenCascade(): Promise<OpenCascadeInstance> {
  if (cachedPromise) {
    return cachedPromise;
  }

  if (isNodeRuntime()) {
    cachedPromise = import('opencascade.js/dist/node.js').then((mod) => mod.default());
    return cachedPromise;
  }

  cachedPromise = Promise.all([
    import('opencascade.js/dist/opencascade.full.js'),
    import('opencascade.js/dist/opencascade.full.wasm?url'),
  ]).then(([jsMod, wasmMod]) => {
    const wasmUrl = wasmMod.default;
    return jsMod.default({
      locateFile(path: string): string {
        if (path.endsWith('.wasm')) {
          return wasmUrl;
        }
        return path;
      },
    });
  });

  return cachedPromise;
}
