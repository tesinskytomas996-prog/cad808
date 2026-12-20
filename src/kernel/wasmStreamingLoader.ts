/**
 * Streaming loader pro WebAssembly moduly geometrického jádra s automatickým
 * fallbackem na `arrayBuffer() + WebAssembly.instantiate()`, pokud server
 * nedodá MIME hlavičku `application/wasm`, a kontrolou připravenosti
 * `SharedArrayBuffer` (COOP/COEP) pro worker pooly.
 */

export interface WasmEnvironmentCapabilities {
  readonly webAssemblySupported: boolean;
  readonly streamingSupported: boolean;
  readonly sharedArrayBufferSupported: boolean;
  readonly crossOriginIsolated: boolean;
}

export interface WasmLoadOptions {
  readonly imports?: WebAssembly.Imports;
  readonly signal?: AbortSignal;
  readonly useCache?: boolean;
}

export interface WasmLoadResult {
  readonly url: string;
  readonly module: WebAssembly.Module;
  readonly instance: WebAssembly.Instance;
  readonly mode: 'streaming' | 'arraybuffer-fallback' | 'cached-module';
  readonly durationMs: number;
  readonly environment: WasmEnvironmentCapabilities;
}

const compiledModuleCache = new Map<string, WebAssembly.Module>();

export function detectWasmCapabilities(): WasmEnvironmentCapabilities {
  const webAssemblySupported = typeof WebAssembly !== 'undefined';
  const streamingSupported =
    webAssemblySupported && typeof WebAssembly.instantiateStreaming === 'function';
  const crossOriginIsolated =
    typeof globalThis.crossOriginIsolated === 'boolean' ? globalThis.crossOriginIsolated : false;
  const sharedArrayBufferSupported =
    typeof SharedArrayBuffer !== 'undefined' && crossOriginIsolated;

  return {
    webAssemblySupported,
    streamingSupported,
    sharedArrayBufferSupported,
    crossOriginIsolated,
  };
}

/**
 * Načte a instanciuje `.wasm` modul pomocí streaming kompilace s bezpečným fallbackem.
 */
export async function instantiateWasmStreamingWithFallback(
  url: string,
  options: WasmLoadOptions = {},
): Promise<WasmLoadResult> {
  const environment = detectWasmCapabilities();
  if (!environment.webAssemblySupported) {
    throw new Error('Prohlížeč nepodporuje WebAssembly.');
  }

  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const imports = options.imports ?? {};
  const useCache = options.useCache ?? true;

  if (useCache) {
    const cached = compiledModuleCache.get(url);
    if (cached) {
      const instance = await WebAssembly.instantiate(cached, imports);
      return {
        url,
        module: cached,
        instance,
        mode: 'cached-module',
        durationMs:
          Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) /
          100,
        environment,
      };
    }
  }

  const response = await fetch(url, { signal: options.signal });
  if (!response.ok) {
    throw new Error(`Nepodařilo se načíst WebAssembly modul "${url}" (HTTP ${response.status}).`);
  }

  const contentType = response.headers?.get('content-type') ?? '';
  let result: WebAssembly.WebAssemblyInstantiatedSource;
  let mode: 'streaming' | 'arraybuffer-fallback' = 'arraybuffer-fallback';

  if (environment.streamingSupported && contentType.includes('application/wasm')) {
    try {
      result = await WebAssembly.instantiateStreaming(response.clone(), imports);
      mode = 'streaming';
    } catch {
      const bytes = await response.arrayBuffer();
      result = await WebAssembly.instantiate(bytes, imports);
      mode = 'arraybuffer-fallback';
    }
  } else {
    const bytes = await response.arrayBuffer();
    result = await WebAssembly.instantiate(bytes, imports);
    mode = 'arraybuffer-fallback';
  }

  if (useCache) {
    compiledModuleCache.set(url, result.module);
  }

  return {
    url,
    module: result.module,
    instance: result.instance,
    mode,
    durationMs:
      Math.round(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt) * 100) /
      100,
    environment,
  };
}

export function clearWasmModuleCache(): void {
  compiledModuleCache.clear();
}
