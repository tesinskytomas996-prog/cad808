import type { ResolvedChamferFeature } from '../../../../data/schema';
import type { IOcctOperation } from '../operationRegistry';
import { buildTopologyMap, resolveEdgeRefs } from '../topologicalNaming';

/**
 * Sražení hran (Chamfer) využívající persistentní identifikaci hran.
 */
export const chamferOperation: IOcctOperation<ResolvedChamferFeature> = {
  kind: 'chamfer',
  execute(feature, { oc, scope, shapes }) {
    const target = shapes.get(feature.targetId);
    if (!target) {
      throw new Error(`Chamfer "${feature.id}": cílové těleso "${feature.targetId}" nebylo nalezeno.`);
    }

    const topo = buildTopologyMap(oc, target, feature.targetId);
    const matchedEdges = resolveEdgeRefs(topo, feature.edgeRefs);
    if (matchedEdges.length === 0) {
      throw new Error(
        `Chamfer "${feature.id}": žádná z persistentních referencí hran nebyla na tělese "${feature.targetId}" nalezena.`,
      );
    }

    const mkChamfer = scope.track(new oc.BRepFilletAPI_MakeChamfer(target));
    for (const entry of matchedEdges) {
      mkChamfer.Add_2(feature.distance, entry.edge);
    }

    const progress = scope.track(new oc.Message_ProgressRange_1());
    mkChamfer.Build(progress);
    if (!mkChamfer.IsDone()) {
      throw new Error(
        `Chamfer "${feature.id}" (d=${feature.distance} mm) selhal — zkontrolujte velikost sražení vůči geometrii.`,
      );
    }

    return scope.track(mkChamfer.Shape());
  },
};
