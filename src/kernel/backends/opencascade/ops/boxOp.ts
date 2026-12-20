import type { ResolvedBoxFeature } from '../../../../data/schema';
import type { IOcctOperation } from '../operationRegistry';
import { applyRigidTransform } from './transformHelper';

export const boxOperation: IOcctOperation<ResolvedBoxFeature> = {
  kind: 'box',
  execute(feature, { oc, scope }) {
    const origin = scope.track(
      new oc.gp_Pnt_3(-feature.width * 0.5, -feature.height * 0.5, -feature.depth * 0.5),
    );
    const maker = scope.track(
      new oc.BRepPrimAPI_MakeBox_3(origin, feature.width, feature.height, feature.depth),
    );
    const rawShape = scope.track(maker.Shape());
    return applyRigidTransform(oc, scope, rawShape, feature.position, feature.rotationDeg);
  },
};
