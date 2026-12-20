import type { ResolvedShellFeature } from '../../../../data/schema';
import type { IOcctOperation } from '../operationRegistry';
import { buildTopologyMap, resolveFaceRefs } from '../topologicalNaming';

/**
 * Vytvoření skořepiny (Shell / duté těleso) s otevřenými plochami vybranými přes persistentní TopoRef.
 */
export const shellOperation: IOcctOperation<ResolvedShellFeature> = {
  kind: 'shell',
  execute(feature, { oc, scope, shapes }) {
    const target = shapes.get(feature.targetId);
    if (!target) {
      throw new Error(`Shell "${feature.id}": cílové těleso "${feature.targetId}" nebylo nalezeno.`);
    }

    const topo = buildTopologyMap(oc, target, feature.targetId);
    const matchedFaces = resolveFaceRefs(topo, feature.openFaceRefs);
    if (matchedFaces.length === 0) {
      throw new Error(
        `Shell "${feature.id}": žádná z otevřených ploch nebyla na tělese "${feature.targetId}" nalezena.`,
      );
    }

    const faceList = scope.track(new oc.TopTools_ListOfShape_1());
    for (const entry of matchedFaces) {
      faceList.Append_1(entry.face);
    }

    const mkShell = scope.track(new oc.BRepOffsetAPI_MakeThickSolid());
    const progress = scope.track(new oc.Message_ProgressRange_1());
    // Záporná tloušťka = vybrání dovnitř tělesa
    const signedOffset = -Math.abs(feature.thickness);
    mkShell.MakeThickSolidByJoin(
      target,
      faceList,
      signedOffset,
      1e-3,
      oc.BRepOffset_Mode.BRepOffset_Skin as never,
      false,
      false,
      oc.GeomAbs_JoinType.GeomAbs_Arc as never,
      false,
      progress,
    );

    if (!mkShell.IsDone()) {
      throw new Error(
        `Shell "${feature.id}" (tloušťka ${feature.thickness} mm) selhal.`,
      );
    }

    return scope.track(mkShell.Shape());
  },
};
