import type { AssemblyDocument } from '../extensions/assembly/schema';
import type { AssemblySceneGraph } from '../extensions/assembly/sceneGraphManager';
import type {
  SceneGraphNodeInstanceInput,
  WebGpuInstancedProfilePipeline,
  WebGpuPipelineStats,
} from '../render/webgpuInstancedProfiles';

/**
 * Tenký adaptér propojující `AssemblySceneGraph` a `AssemblyDocument`
 * na `WebGpuInstancedProfilePipeline` při zachování přísné izolace vrstev
 * (`src/render` nikdy neimportuje `src/extensions` ani opačně).
 */
export function mapSceneGraphToProfileInstances(
  sceneGraph: AssemblySceneGraph,
  assembly: AssemblyDocument,
  selectedIds: ReadonlySet<string> = new Set(),
): readonly SceneGraphNodeInstanceInput[] {
  const compMap = new Map(assembly.components.map((c) => [c.id, c]));
  const instances: SceneGraphNodeInstanceInput[] = [];

  for (const node of sceneGraph.getAllNodes()) {
    const comp = compMap.get(node.id);
    if (!comp) continue;

    instances.push({
      id: node.id,
      profileCode: comp.profileCode,
      worldMatrix: node.worldMatrix,
      sectionWidthMm: comp.sectionWidthMm,
      sectionHeightMm: comp.sectionHeightMm,
      lengthMm: comp.lengthMm,
      visible: node.visible,
      selected: selectedIds.has(node.id),
      isDirty: node.isDirty,
      colorRgb: comp.approximate ? [0.78, 0.72, 0.56] : [0.64, 0.73, 0.82],
    });
  }

  return instances;
}

/**
 * Přepočítá špinavé matice scénového grafu a jedním voláním synchronizuje
 * všechny viditelné profily do WebGPU (nebo fallback Three.js) instanční pipeline.
 */
export function syncSceneGraphToWebGpuPipeline(
  sceneGraph: AssemblySceneGraph,
  assembly: AssemblyDocument,
  pipeline: WebGpuInstancedProfilePipeline,
  selectedIds: ReadonlySet<string> = new Set(),
): WebGpuPipelineStats {
  sceneGraph.updateMatrices();
  const instances = mapSceneGraphToProfileInstances(sceneGraph, assembly, selectedIds);
  return pipeline.syncFromSceneGraphNodes(instances);
}
