import { buildDependencyGraph } from '../data/dependencyGraph';
import { isFeatureEnabled } from '../data/featureHistory';
import type { ICadPlugin, PluginContext, PluginRunResult } from './pluginApi';

/**
 * Ukázkový plugin z Kroku 11.
 * Přistupuje k modelu i jádru VÝHRADNĚ přes definované rozhraní PluginContext
 * (žádný import OpenCascade.js ani Three.js).
 */
export const modelDiagnosticsPlugin: ICadPlugin = {
  id: 'sample-model-diagnostics',
  name: 'Diagnostika modelu (ukázkový plugin)',
  version: '1.0.0',
  kind: 'diagnostic',
  implemented: true,
  async run(context: PluginContext): Promise<PluginRunResult> {
    const snapshot = context.getSnapshot();
    const graph = buildDependencyGraph(snapshot.document);
    const activeFeatures = snapshot.document.features.filter((f) => isFeatureEnabled(f)).length;
    const disabledFeatures = snapshot.document.features.length - activeFeatures;
    const [sx, sy, sz] = snapshot.boundsSizeMm;
    const bboxVolume = Math.max(0, sx * sy * sz);
    const fillRatio = bboxVolume > 0 ? Math.min(100, (snapshot.totalVolumeMm3 / bboxVolume) * 100) : 0;

    return {
      ok: true,
      title: `Diagnostika: ${snapshot.document.name}`,
      summary: `Objem ${snapshot.totalVolumeMm3.toLocaleString('cs-CZ')} mm³ (${fillRatio.toFixed(1)} % obálky), ${activeFeatures} aktivních prvků.`,
      details: [
        `Jádro: ${context.kernel.getCapabilitiesSummary()} (poslední build ${context.kernel.getLastBuildTimeMs()} ms)`,
        `Prvky historie: ${activeFeatures} aktivních, ${disabledFeatures} vypnutých`,
        `Parametrů: ${Object.keys(snapshot.document.parameters).length}, uzlů grafu závislostí: ${Object.keys(graph.nodes).length}`,
        `Rozměry obálky: ${sx} × ${sy} × ${sz} mm, sítí: ${snapshot.partCount} těles / ${snapshot.triangleCount} trojúhelníků`,
      ],
    };
  },
};
