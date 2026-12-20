import type { ResolvedSphereFeature } from '../../../../data/schema';
import type { IOcctOperation } from '../operationRegistry';
import { applyRigidTransform } from './transformHelper';

export const sphereOperation: IOcctOperation<ResolvedSphereFeature> = {
  kind: 'sphere',
  execute(feature, { oc, scope }) {
    const maker = scope.track(new oc.BRepPrimAPI_MakeSphere_1(feature.radius));
    const rawShape = scope.track(maker.Shape());
    return applyRigidTransform(oc, scope, rawShape, feature.position, feature.rotationDeg);
  },
};
