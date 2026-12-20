import type { OpenCascadeInstance, TopoDS_Shape } from 'opencascade.js';
import type { ResolvedVec3 } from '../../../../data/schema';
import type { OcctScope } from '../occtScope';

/**
 * Aplikuje rotaci (Euler XYZ ve stupních) a posun na B-Rep tvar a sleduje všechny dočasné WASM objekty.
 */
export function applyRigidTransform(
  oc: OpenCascadeInstance,
  scope: OcctScope,
  shape: TopoDS_Shape,
  position: ResolvedVec3,
  rotationDeg: ResolvedVec3,
): TopoDS_Shape {
  const [tx, ty, tz] = position;
  const [rxDeg, ryDeg, rzDeg] = rotationDeg;
  const hasRot = rxDeg !== 0 || ryDeg !== 0 || rzDeg !== 0;
  const hasPos = tx !== 0 || ty !== 0 || tz !== 0;

  if (!hasRot && !hasPos) {
    return shape;
  }

  const degToRad = Math.PI / 180;
  const combined = scope.track(new oc.gp_Trsf_1());

  if (tx !== 0 || ty !== 0 || tz !== 0) {
    const vec = scope.track(new oc.gp_Vec_4(tx, ty, tz));
    const trans = scope.track(new oc.gp_Trsf_1());
    trans.SetTranslation_1(vec);
    combined.Multiply(trans);
  }

  const applyAxisRotation = (ax: number, ay: number, az: number, angleDeg: number) => {
    if (angleDeg === 0) return;
    const origin = scope.track(new oc.gp_Pnt_3(0, 0, 0));
    const dir = scope.track(new oc.gp_Dir_4(ax, ay, az));
    const axis = scope.track(new oc.gp_Ax1_2(origin, dir));
    const rot = scope.track(new oc.gp_Trsf_1());
    rot.SetRotation_1(axis, angleDeg * degToRad);
    combined.Multiply(rot);
  };

  // Pořadí Euler XYZ shodné se zástupným tessellátorem i Three.js
  applyAxisRotation(0, 0, 1, rzDeg);
  applyAxisRotation(0, 1, 0, ryDeg);
  applyAxisRotation(1, 0, 0, rxDeg);

  const builder = scope.track(new oc.BRepBuilderAPI_Transform_2(shape, combined, true));
  const transformed = scope.track(builder.Shape());
  return transformed;
}
