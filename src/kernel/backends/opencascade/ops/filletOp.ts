import type { ResolvedFilletFeature } from '../../../../data/schema';
import type { IOcctOperation } from '../operationRegistry';
import { buildTopologyMap, resolveEdgeRefs } from '../topologicalNaming';

/**
 * Zaoblení hran (Fillet) využívající persistentní identifikaci hran (TopoRef + fingerprint fallback).
 */
export const filletOperation: IOcctOperation<ResolvedFilletFeature> = {
  kind: 'fillet',
  execute(feature, { oc, scope, shapes }) {
    const target = shapes.get(feature.targetId);
    if (!target) {
      throw new Error(`Fillet "${feature.id}": cílové těleso "${feature.targetId}" nebylo nalezeno.`);
    }

    const topo = buildTopologyMap(oc, target, feature.targetId);
    const matchedEdges = resolveEdgeRefs(topo, feature.edgeRefs);
    if (matchedEdges.length === 0) {
      throw new Error(
        `Fillet "${feature.id}": žádná z persistentních referencí hran nebyla na tělese "${feature.targetId}" nalezena.`,
      );
    }

    const mkFillet = scope.track(
      new oc.BRepFilletAPI_MakeFillet(target, oc.ChFi3d_FilletShape.ChFi3d_Rational as never),
    );
    for (const entry of matchedEdges) {
      mkFillet.Add_2(feature.radius, entry.edge);
    }

    const progress = scope.track(new oc.Message_ProgressRange_1());
    mkFillet.Build(progress);
    if (!mkFillet.IsDone()) {
      throw new Error(
        `Fillet "${feature.id}" (R=${feature.radius} mm) selhal — zkontrolujte velikost poloměru vůči geometrii.`,
      );
    }

    return scope.track(mkFillet.Shape());
  },
};
