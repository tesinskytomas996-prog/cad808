import type { ResolvedCylinderFeature } from '../../../../data/schema';
import type { IOcctOperation } from '../operationRegistry';
import { applyRigidTransform } from './transformHelper';

export const cylinderOperation: IOcctOperation<ResolvedCylinderFeature> = {
  kind: 'cylinder',
  execute(feature, { oc, scope }) {
    // Válec centrovaný podle osy Y (spodní podstava v -height/2, horní v +height/2)
    const origin = scope.track(new oc.gp_Pnt_3(0, -feature.height * 0.5, 0));
    const dirY = scope.track(new oc.gp_Dir_4(0, 1, 0));
    const axis = scope.track(new oc.gp_Ax2_3(origin, dirY));
    const maker = scope.track(new oc.BRepPrimAPI_MakeCylinder_3(axis, feature.radius, feature.height));
    const rawShape = scope.track(maker.Shape());
    return applyRigidTransform(oc, scope, rawShape, feature.position, feature.rotationDeg);
  },
};
