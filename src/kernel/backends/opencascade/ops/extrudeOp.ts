import type { ResolvedExtrudeFeature } from '../../../../data/schema';
import type { IOcctOperation } from '../operationRegistry';
import { applyRigidTransform } from './transformHelper';

/**
 * Vysunutí (Extrude) uzavřeného 2D polygonového profilu v rovině XZ podél osy +Y.
 */
export const extrudeOperation: IOcctOperation<ResolvedExtrudeFeature> = {
  kind: 'extrude',
  execute(feature, { oc, scope }) {
    if (feature.profile.length < 3) {
      throw new Error(`Extrude "${feature.id}" vyžaduje alespoň 3 body profilu.`);
    }

    const poly = scope.track(new oc.BRepBuilderAPI_MakePolygon_1());
    for (const [x, z] of feature.profile) {
      const pnt = scope.track(new oc.gp_Pnt_3(x, 0, z));
      poly.Add_1(pnt);
    }
    poly.Close();

    if (!poly.IsDone()) {
      throw new Error(`Extrude "${feature.id}": nelze vytvořit uzavřený polygon profilu.`);
    }

    const wire = scope.track(poly.Wire());
    const faceBuilder = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
    if (!faceBuilder.IsDone()) {
      throw new Error(`Extrude "${feature.id}": nelze vytvořit rovinnou plochu profilu.`);
    }
    const face = scope.track(faceBuilder.Face());
    const vec = scope.track(new oc.gp_Vec_4(0, feature.height, 0));
    const prism = scope.track(new oc.BRepPrimAPI_MakePrism_1(face, vec, false, true));
    const rawShape = scope.track(prism.Shape());

    return applyRigidTransform(oc, scope, rawShape, feature.position, feature.rotationDeg);
  },
};
