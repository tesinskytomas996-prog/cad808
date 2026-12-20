import type { OpenCascadeInstance, TopoDS_Shape } from 'opencascade.js';
import type {
  EdgeMeshPolyline,
  FaceMeshRange,
  MeshMaterialKey,
  PartMeshPacket,
} from '../../meshTypes';
import { withOcctScope } from './occtScope';
import { buildTopologyMap } from './topologicalNaming';

export interface ShapeMassProperties {
  readonly volumeMm3: number;
  readonly surfaceAreaMm2: number;
}

export function computeShapeMassProperties(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
): ShapeMassProperties {
  return withOcctScope((scope) => {
    const volProps = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, volProps, false, false, false);

    const surfProps = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.SurfaceProperties_1(shape, surfProps, false, false);

    return {
      volumeMm3: Math.abs(volProps.Mass()),
      surfaceAreaMm2: Math.abs(surfProps.Mass()),
    };
  });
}

function sampleEdgePolylines(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  partId: string,
): EdgeMeshPolyline[] {
  const topo = buildTopologyMap(oc, shape, partId);
  const polylines: EdgeMeshPolyline[] = [];

  withOcctScope((scope) => {
    for (const entry of topo.edges) {
      const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(entry.edge));
      const first = adaptor.FirstParameter();
      const last = adaptor.LastParameter();
      const curveType = entry.fingerprint.surfaceOrCurveType;
      const segments = curveType === 'line' ? 1 : 28;
      const pts = new Float32Array((segments + 1) * 3);

      for (let i = 0; i <= segments; i += 1) {
        const u = first + ((last - first) * i) / segments;
        const p = scope.track(adaptor.Value(u));
        pts[i * 3] = p.X();
        pts[i * 3 + 1] = p.Y();
        pts[i * 3 + 2] = p.Z();
      }

      polylines.push({
        edgeId: entry.topoId,
        semanticId: entry.semanticId,
        curveType,
        points: pts,
      });
    }
  });

  return polylines;
}

/**
 * Tesselluje OpenCascade B-Rep těleso na typovaná pole (vrcholy, normály, indexy),
 * ukládá unikátní rozsahy trojúhelníků (faceRanges) i přesné křivky B-Rep hran (edges).
 * Všechny alokované dočasné OCCT objekty jsou deterministicky uvolněny přes delete().
 */
export function tessellateOcctShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  partId: string,
  name: string,
  materialKey: MeshMaterialKey,
  linearDeflection = 0.25,
  angularDeflectionRad = 0.35,
): PartMeshPacket {
  const mass = computeShapeMassProperties(oc, shape);

  return withOcctScope((scope) => {
    scope.track(
      new oc.BRepMesh_IncrementalMesh_2(shape, linearDeflection, false, angularDeflectionRad, false),
    );

    const positionsList: number[] = [];
    const normalsList: number[] = [];
    const indicesList: number[] = [];
    const faceRanges: FaceMeshRange[] = [];

    const topo = buildTopologyMap(oc, shape, partId);

    for (const faceEntry of topo.faces) {
      const face = faceEntry.face;
      const loc = scope.track(new oc.TopLoc_Location_1());
      const hTri = scope.track(oc.BRep_Tool.Triangulation(face, loc, 0));

      if (hTri.IsNull()) {
        continue;
      }

      const tri = hTri.get();
      const nbNodes = tri.NbNodes();
      const nbTriangles = tri.NbTriangles();
      const isReversed = face.Orientation_1() === oc.TopAbs_Orientation.TopAbs_REVERSED;
      const trsf = loc.IsIdentity() ? null : scope.track(loc.Transformation());

      const vertexOffset = positionsList.length / 3;
      const indexOffset = indicesList.length;

      for (let i = 1; i <= nbNodes; i += 1) {
        const pnt = scope.track(tri.Node(i));
        if (trsf) {
          const tp = scope.track(pnt.Transformed(trsf));
          positionsList.push(tp.X(), tp.Y(), tp.Z());
        } else {
          positionsList.push(pnt.X(), pnt.Y(), pnt.Z());
        }
        normalsList.push(0, 0, 0);
      }

      for (let t = 1; t <= nbTriangles; t += 1) {
        const triangle = scope.track(tri.Triangle(t));
        const i1 = triangle.Value(1) - 1;
        const i2 = triangle.Value(2) - 1;
        const i3 = triangle.Value(3) - 1;

        const a = i1;
        const b = isReversed ? i3 : i2;
        const c = isReversed ? i2 : i3;

        const ga = vertexOffset + a;
        const gb = vertexOffset + b;
        const gc = vertexOffset + c;
        indicesList.push(ga, gb, gc);

        const ax = positionsList[ga * 3] ?? 0;
        const ay = positionsList[ga * 3 + 1] ?? 0;
        const az = positionsList[ga * 3 + 2] ?? 0;
        const bx = positionsList[gb * 3] ?? 0;
        const by = positionsList[gb * 3 + 1] ?? 0;
        const bz = positionsList[gb * 3 + 2] ?? 0;
        const cx = positionsList[gc * 3] ?? 0;
        const cy = positionsList[gc * 3 + 1] ?? 0;
        const cz = positionsList[gc * 3 + 2] ?? 0;

        const abx = bx - ax;
        const aby = by - ay;
        const abz = bz - az;
        const acx = cx - ax;
        const acy = cy - ay;
        const acz = cz - az;

        const fnx = aby * acz - abz * acy;
        const fny = abz * acx - abx * acz;
        const fnz = abx * acy - aby * acx;

        normalsList[ga * 3] = (normalsList[ga * 3] ?? 0) + fnx;
        normalsList[ga * 3 + 1] = (normalsList[ga * 3 + 1] ?? 0) + fny;
        normalsList[ga * 3 + 2] = (normalsList[ga * 3 + 2] ?? 0) + fnz;

        normalsList[gb * 3] = (normalsList[gb * 3] ?? 0) + fnx;
        normalsList[gb * 3 + 1] = (normalsList[gb * 3 + 1] ?? 0) + fny;
        normalsList[gb * 3 + 2] = (normalsList[gb * 3 + 2] ?? 0) + fnz;

        normalsList[gc * 3] = (normalsList[gc * 3] ?? 0) + fnx;
        normalsList[gc * 3 + 1] = (normalsList[gc * 3 + 1] ?? 0) + fny;
        normalsList[gc * 3 + 2] = (normalsList[gc * 3 + 2] ?? 0) + fnz;
      }

      for (let i = 0; i < nbNodes; i += 1) {
        const base = (vertexOffset + i) * 3;
        const nx = normalsList[base] ?? 0;
        const ny = normalsList[base + 1] ?? 0;
        const nz = normalsList[base + 2] ?? 0;
        const len = Math.hypot(nx, ny, nz) || 1;
        normalsList[base] = nx / len;
        normalsList[base + 1] = ny / len;
        normalsList[base + 2] = nz / len;
      }

      const indexCount = indicesList.length - indexOffset;
      if (indexCount > 0) {
        faceRanges.push({
          faceId: faceEntry.topoId,
          semanticId: faceEntry.semanticId,
          surfaceType: faceEntry.fingerprint.surfaceOrCurveType,
          indexOffset,
          indexCount,
        });
      }
    }

    const edges = sampleEdgePolylines(oc, shape, partId);

    const positions = new Float32Array(positionsList);
    const normals = new Float32Array(normalsList);
    const indices = new Uint32Array(indicesList);

    return {
      partId,
      name,
      materialKey,
      positions,
      normals,
      indices,
      vertexCount: positions.length / 3,
      triangleCount: indices.length / 3,
      faceRanges,
      edges,
      volumeMm3: mass.volumeMm3,
      surfaceAreaMm2: mass.surfaceAreaMm2,
    };
  });
}
