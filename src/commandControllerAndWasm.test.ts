import { describe, expect, it, vi } from 'vitest';
import {
  clearWasmModuleCache,
  detectWasmCapabilities,
  instantiateWasmStreamingWithFallback,
} from './kernel/wasmStreamingLoader';
import { UnifiedDependencyGraph } from './app/state/dependencyGraph';
import {
  createAddDependencyEdgeCommand,
  createToggleApproximateCommand,
  createUpdateNodePayloadCommand,
  UiCommandController,
} from './app/uiCommandController';

// Minimální validní WebAssembly modul exportující `add(i32, i32) -> i32`
const MINIMAL_ADD_WASM_BYTES = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00,
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
]);

describe('UI command controller & streaming WebAssembly loader', () => {
  it('zabalí UI akce do příkazů pro DAG, podporuje Undo/Redo a atomicky vrátí chybu cyklu', () => {
    const graph = new UnifiedDependencyGraph([
      {
        id: 'p_width',
        kind: 'parameter',
        label: 'Šířka',
        dependsOn: [],
        payload: { widthMm: 1200 },
        approximate: false,
        provenance: {},
      },
      {
        id: 'geom_frame',
        kind: 'feature',
        label: 'Rám',
        dependsOn: ['p_width'],
        payload: {},
        approximate: false,
        provenance: {},
      },
      {
        id: 'res_bom',
        kind: 'result',
        label: 'Kusovník',
        dependsOn: ['geom_frame'],
        payload: {},
        approximate: false,
        provenance: {},
      },
    ]);

    const controller = new UiCommandController(graph);
    const events: string[] = [];
    controller.subscribe((o) => events.push(`${o.ok ? 'OK' : 'ERR'}:${o.label}`));

    const r1 = controller.dispatch(
      createUpdateNodePayloadCommand('p_width', { widthMm: 1500 }, 'Nastavit šířku 1500 mm'),
    );
    expect(r1.ok).toBe(true);
    expect(r1.affectedNodeIds).toContain('res_bom');
    expect(graph.getActiveRevision().nodes.p_width?.payload.widthMm).toBe(1500);

    const r2 = controller.dispatch(createToggleApproximateCommand('geom_frame', true));
    expect(r2.ok).toBe(true);
    expect(graph.getActiveRevision().nodes.geom_frame?.approximate).toBe(true);

    // Pokus o zavedení cyklu p_width -> geom_frame -> p_width musí bezpečně selhat s rollbackem
    const rCycle = controller.dispatch(
      createAddDependencyEdgeCommand('p_width', 'geom_frame', 'Zakázaná cyklická vazba'),
    );
    expect(rCycle.ok).toBe(false);
    expect(rCycle.error).toContain('cyklus');
    expect(graph.getActiveRevision().nodes.p_width?.dependsOn).toEqual([]);

    // Undo / Redo pracují deterministicky
    const undone = controller.undo();
    expect(undone?.ok).toBe(true);
    expect(graph.getActiveRevision().nodes.geom_frame?.approximate).toBe(false);

    const redone = controller.redo();
    expect(redone?.ok).toBe(true);
    expect(graph.getActiveRevision().nodes.geom_frame?.approximate).toBe(true);
    expect(events.length).toBeGreaterThanOrEqual(4);
  });

  it('detekuje WebAssembly schopnosti, instanciuje modul a využívá cache', async () => {
    clearWasmModuleCache();
    const caps = detectWasmCapabilities();
    expect(caps.webAssemblySupported).toBe(true);

    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockImplementation(
      async () =>
        new Response(MINIMAL_ADD_WASM_BYTES, {
          status: 200,
          headers: { 'content-type': 'application/wasm' },
        }),
    ) as typeof fetch;

    try {
      const first = await instantiateWasmStreamingWithFallback('/assets/test_add.wasm');
      const addFn = first.instance.exports.add as (a: number, b: number) => number;
      expect(addFn(17, 25)).toBe(42);
      expect(['streaming', 'arraybuffer-fallback']).toContain(first.mode);

      const second = await instantiateWasmStreamingWithFallback('/assets/test_add.wasm');
      expect(second.mode).toBe('cached-module');
      const addFn2 = second.instance.exports.add as (a: number, b: number) => number;
      expect(addFn2(10, 5)).toBe(15);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
