import type { ResolvedRevolveFeature } from '../../../../data/schema';
import type { IOcctOperation } from '../operationRegistry';
import { applyRigidTransform } from './transformHelper';

/**
 * Rotace (Revolve) uzavřeného 2D profilu [poloměr, y] kolem osy Y.
 */
export const revolveOperation: IOcctOperation<ResolvedRevolveFeature> = {
  kind: 'revolve',
  execute(feature, { oc, scope }) {
    if (feature.profile.length < 3) {
      throw new Error(`Revolve "${feature.id}" vyžaduje alespoň 3 body profilu.`);
    }
    if (feature.angleDeg <= 0 || feature.angleDeg > 360) {
      throw new Error(`Revolve "${feature.id}": úhel rotace musí být v intervalu (0, 360] stupňů.`);
    }

    const poly = scope.track(new oc.BRepBuilderAPI_MakePolygon_1());
    for (const [r, y] of feature.profile) {
      const pnt = scope.track(new oc.gp_Pnt_3(r, y, 0));
      poly.Add_1(pnt);
    }
    poly.Close();

    if (!poly.IsDone()) {
      throw new Error(`Revolve "${feature.id}": nelze vytvořit uzavřený profil.`);
    }

    const wire = scope.track(poly.Wire());
    const faceBuilder = scope.track(new oc.BRepBuilderAPI_MakeFace_15(wire, true));
    if (!faceBuilder.IsDone()) {
      throw new Error(`Revolve "${feature.id}": nelze vytvořit rovinnou plochu profilu.`);
    }
    const face = scope.track(faceBuilder.Face());
    const origin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
    const dir = scope.track(new oc.gp_Dir_4(0, 1, 0));
    const axis = scope.track(new oc.gp_Ax1_2(origin, dir));
    const angleRad = (feature.angleDeg * Math.PI) / 180;
    const rev = scope.track(new oc.BRepPrimAPI_MakeRevol_1(face, axis, angleRad, true));
    const rawShape = scope.track(rev.Shape());

    return applyRigidTransform(oc, scope, rawShape, feature.position, feature.rotationDeg);
  },
};
