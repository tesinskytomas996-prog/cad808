declare module 'opencascade.js/dist/opencascade.full.js' {
  import type { OpenCascadeInstance } from 'opencascade.js';
  export default function init(moduleArg?: Record<string, unknown>): Promise<OpenCascadeInstance>;
}

declare module 'opencascade.js/dist/opencascade.full.wasm?url' {
  const wasmUrl: string;
  export default wasmUrl;
}

declare module 'opencascade.js/dist/node.js' {
  import type { OpenCascadeInstance } from 'opencascade.js';
  export default function initOpenCascade(settings?: {
    mainWasm?: string;
    module?: Record<string, unknown>;
  }): Promise<OpenCascadeInstance>;
}
