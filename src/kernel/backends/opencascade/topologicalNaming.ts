import type { OpenCascadeInstance, TopoDS_Edge, TopoDS_Face, TopoDS_Shape } from 'opencascade.js';
import type {
  GeometricFingerprint,
  ResolvedVec3,
  SurfaceOrCurveType,
  TopoRef,
} from '../../../data/schema';
import { withOcctScope } from './occtScope';

/**
 * Persistentní topologické pojmenování ploch a hran podle strategie z Kroku 1:
 * 1) Každá unikátní B-Rep entita (TopTools_IndexedMapOfShape) dostane geometrický otisk
 *    (typ plochy/křivky, těžiště, normála/směr, plocha/délka, bbox) i deterministické sémantické ID.
 * 2) Rozlišení TopoRef zkouší:
 *    a) sémantické selektory (`selector:outer-top`, `selector:outer-bottom`, `selector:vertical`,
 *       `selector:bore-top`, `selector:all`, `face:top`, `face:bottom`)
 *    b) přesnou shodu `entityId` nebo `semanticId`
 *    c) shodu podle vážené podobnosti `GeometricFingerprint` (přežije změnu parametrů).
 *
 * Otevřená omezení (zdokumentováno dle Kroku 9):
 * - Při extrémních změnách parametrů, které změní počet ploch/hran (např. průnik dvou děr),
 *   se může pořadí hran v TopTools_IndexedMapOfShape posunout a fallback fingerprint nemusí být jednoznačný.
 * - Sémantické selektory jsou optimalizované pro prizmatická tělesa s Y-up osou.
 */

export interface NamedFaceEntry {
  readonly index: number;
  readonly topoId: string;
  readonly semanticId: string;
  readonly face: TopoDS_Face;
  readonly fingerprint: GeometricFingerprint;
}

export interface NamedEdgeEntry {
  readonly index: number;
  readonly topoId: string;
  readonly semanticId: string;
  readonly edge: TopoDS_Edge;
  readonly fingerprint: GeometricFingerprint;
}

export interface ShapeTopologyMap {
  readonly partId: string;
  readonly faces: readonly NamedFaceEntry[];
  readonly edges: readonly NamedEdgeEntry[];
}

function getBBox(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
): { readonly min: ResolvedVec3; readonly max: ResolvedVec3; readonly center: ResolvedVec3 } {
  return withOcctScope((scope) => {
    const box = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, box, false);
    if (box.IsVoid()) {
      return { min: [0, 0, 0], max: [0, 0, 0], center: [0, 0, 0] };
    }
    const minX = box.CornerMin().X();
    const minY = box.CornerMin().Y();
    const minZ = box.CornerMin().Z();
    const maxX = box.CornerMax().X();
    const maxY = box.CornerMax().Y();
    const maxZ = box.CornerMax().Z();
    return {
      min: [minX, minY, minZ],
      max: [maxX, maxY, maxZ],
      center: [(minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5],
    };
  });
}

function classifyFaceType(oc: OpenCascadeInstance, face: TopoDS_Face): SurfaceOrCurveType {
  return withOcctScope((scope) => {
    const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    const t = adaptor.GetType();
    if (t === oc.GeomAbs_SurfaceType.GeomAbs_Plane) return 'plane';
    if (t === oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) return 'cylinder';
    if (t === oc.GeomAbs_SurfaceType.GeomAbs_Cone) return 'cone';
    if (t === oc.GeomAbs_SurfaceType.GeomAbs_Sphere) return 'sphere';
    if (t === oc.GeomAbs_SurfaceType.GeomAbs_Torus) return 'torus';
    if (t === oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface) return 'bspline';
    return 'other';
  });
}

function classifyEdgeType(oc: OpenCascadeInstance, edge: TopoDS_Edge): SurfaceOrCurveType {
  return withOcctScope((scope) => {
    const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    const t = adaptor.GetType();
    if (t === oc.GeomAbs_CurveType.GeomAbs_Line) return 'line';
    if (t === oc.GeomAbs_CurveType.GeomAbs_Circle) return 'circle';
    if (t === oc.GeomAbs_CurveType.GeomAbs_BSplineCurve) return 'bspline';
    return 'other';
  });
}

function computeFaceNormalHint(
  oc: OpenCascadeInstance,
  face: TopoDS_Face,
): ResolvedVec3 | undefined {
  return withOcctScope((scope) => {
    const adaptor = scope.track(new oc.BRepAdaptor_Surface_2(face, true));
    if (adaptor.GetType() !== oc.GeomAbs_SurfaceType.GeomAbs_Plane) {
      return undefined;
    }
    const dir = adaptor.Plane().Axis().Direction();
    const sign = face.Orientation_1() === oc.TopAbs_Orientation.TopAbs_REVERSED ? -1 : 1;
    return [dir.X() * sign, dir.Y() * sign, dir.Z() * sign];
  });
}

function computeEdgeDirectionHint(
  oc: OpenCascadeInstance,
  edge: TopoDS_Edge,
): ResolvedVec3 | undefined {
  return withOcctScope((scope) => {
    const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
    if (adaptor.GetType() === oc.GeomAbs_CurveType.GeomAbs_Line) {
      const dir = adaptor.Line().Direction();
      return [dir.X(), dir.Y(), dir.Z()];
    }
    if (adaptor.GetType() === oc.GeomAbs_CurveType.GeomAbs_Circle) {
      const dir = adaptor.Circle().Axis().Direction();
      return [dir.X(), dir.Y(), dir.Z()];
    }
    return undefined;
  });
}

function computeFaceSemanticRole(
  normal: ResolvedVec3 | undefined,
  surfaceType: SurfaceOrCurveType,
  idx: number,
): string {
  if (surfaceType === 'cylinder') return `cyl-${idx}`;
  if (surfaceType === 'sphere') return `sph-${idx}`;
  if (!normal) return `${surfaceType}-${idx}`;
  const [nx, ny, nz] = normal;
  if (ny > 0.9) return 'top';
  if (ny < -0.9) return 'bottom';
  if (nx > 0.9) return 'right';
  if (nx < -0.9) return 'left';
  if (nz > 0.9) return 'front';
  if (nz < -0.9) return 'back';
  return `plane-${idx}`;
}

function computeEdgeSemanticRole(
  curveType: SurfaceOrCurveType,
  dir: ResolvedVec3 | undefined,
  center: ResolvedVec3,
  overallMin: ResolvedVec3,
  overallMax: ResolvedVec3,
  idx: number,
): string {
  const height = Math.max(1e-3, overallMax[1] - overallMin[1]);
  const tol = Math.max(0.25, height * 0.04);
  const atTop = Math.abs(center[1] - overallMax[1]) <= tol;
  const atBottom = Math.abs(center[1] - overallMin[1]) <= tol;

  if (curveType === 'circle') {
    if (atTop) return `circle-top-${idx}`;
    if (atBottom) return `circle-bottom-${idx}`;
    return `circle-${idx}`;
  }

  if (dir && Math.abs(dir[1]) > 0.9) {
    return `vertical-${idx}`;
  }
  if (atTop) return `outer-top-${idx}`;
  if (atBottom) return `outer-bottom-${idx}`;
  return `${curveType}-${idx}`;
}

/**
 * Sestaví mapu unikátních ploch a hran s geometrickým otiskem a sémantickým ID.
 * Používá TopTools_IndexedMapOfShape, takže sdílené hrany nejsou duplikovány.
 * POZN: Objekty face/edge vrácené v polích jsou platné po dobu existence vstupního shape.
 */
export function buildTopologyMap(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  partId: string,
): ShapeTopologyMap {
  const overall = getBBox(oc, shape);

  const faces: NamedFaceEntry[] = [];
  const edges: NamedEdgeEntry[] = [];

  withOcctScope((scope) => {
    const faceMap = scope.track(new oc.TopTools_IndexedMapOfShape_1());
    oc.TopExp.MapShapes_1(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_FACE as never,
      faceMap,
    );

    const nbFaces = faceMap.Extent();
    for (let i = 1; i <= nbFaces; i += 1) {
      const fShape = faceMap.FindKey(i);
      const face = oc.TopoDS.Face_1(fShape);
      const surfaceType = classifyFaceType(oc, face);
      const bbox = getBBox(oc, face);
      const normal = computeFaceNormalHint(oc, face);

      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.SurfaceProperties_1(face, props, false, false);
      const area = Math.abs(props.Mass());
      const role = computeFaceSemanticRole(normal, surfaceType, i - 1);

      faces.push({
        index: i - 1,
        topoId: `${partId}:face:${i - 1}`,
        semanticId: `${partId}:face:${role}`,
        face,
        fingerprint: {
          surfaceOrCurveType: surfaceType,
          centroid: bbox.center,
          normalOrDirection: normal,
          areaOrLength: area,
          bboxMin: bbox.min,
          bboxMax: bbox.max,
          adjacentIds: [],
        },
      });
    }

    const edgeMap = scope.track(new oc.TopTools_IndexedMapOfShape_1());
    oc.TopExp.MapShapes_1(
      shape,
      oc.TopAbs_ShapeEnum.TopAbs_EDGE as never,
      edgeMap,
    );

    const nbEdges = edgeMap.Extent();
    for (let i = 1; i <= nbEdges; i += 1) {
      const eShape = edgeMap.FindKey(i);
      const edge = oc.TopoDS.Edge_1(eShape);
      // Vynecháme degenerované hrany (např. póly koule), které nelze zaoblit/srazit
      if (oc.BRep_Tool.Degenerated(edge)) {
        continue;
      }

      const curveType = classifyEdgeType(oc, edge);
      const bbox = getBBox(oc, edge);
      const dir = computeEdgeDirectionHint(oc, edge);

      const props = scope.track(new oc.GProp_GProps_1());
      oc.BRepGProp.LinearProperties(edge, props, false, false);
      const length = Math.abs(props.Mass());
      if (length < 1e-4) {
        continue;
      }

      const role = computeEdgeSemanticRole(
        curveType,
        dir,
        bbox.center,
        overall.min,
        overall.max,
        edges.length,
      );

      edges.push({
        index: edges.length,
        topoId: `${partId}:edge:${edges.length}`,
        semanticId: `${partId}:edge:${role}`,
        edge,
        fingerprint: {
          surfaceOrCurveType: curveType,
          centroid: bbox.center,
          normalOrDirection: dir,
          areaOrLength: length,
          bboxMin: bbox.min,
          bboxMax: bbox.max,
          adjacentIds: [],
        },
      });
    }
  });

  return { partId, faces, edges };
}

function fingerprintDistance(a: GeometricFingerprint, b: GeometricFingerprint): number {
  const typePenalty = a.surfaceOrCurveType === b.surfaceOrCurveType ? 0 : 10;
  const dist = Math.hypot(
    a.centroid[0] - b.centroid[0],
    a.centroid[1] - b.centroid[1],
    a.centroid[2] - b.centroid[2],
  );
  let dirPenalty = 0;
  if (a.normalOrDirection && b.normalOrDirection) {
    const dot = Math.abs(
      a.normalOrDirection[0] * b.normalOrDirection[0] +
        a.normalOrDirection[1] * b.normalOrDirection[1] +
        a.normalOrDirection[2] * b.normalOrDirection[2],
    );
    dirPenalty = (1 - Math.min(1, dot)) * 5;
  }
  const sizeRatio = Math.abs(a.areaOrLength - b.areaOrLength) / Math.max(1, b.areaOrLength);
  return typePenalty + dist * 0.05 + dirPenalty + sizeRatio * 2;
}

/**
 * Vyřeší seznam TopoRef pro hrany (pro Fillet / Chamfer).
 * Přežije změnu parametrů díky sémantickým selektorům a fingerprint fallbacku.
 */
export function resolveEdgeRefs(
  topoMap: ShapeTopologyMap,
  refs: readonly TopoRef[],
): NamedEdgeEntry[] {
  const selected = new Map<string, NamedEdgeEntry>();

  for (const ref of refs) {
    const id = ref.entityId;

    if (id === 'selector:all') {
      topoMap.edges.forEach((e) => selected.set(e.topoId, e));
      continue;
    }
    if (id === 'selector:outer-top') {
      for (const e of topoMap.edges) {
        if (e.semanticId.includes(':edge:outer-top-')) {
          selected.set(e.topoId, e);
        }
      }
      continue;
    }
    if (id === 'selector:outer-bottom') {
      for (const e of topoMap.edges) {
        if (e.semanticId.includes(':edge:outer-bottom-')) {
          selected.set(e.topoId, e);
        }
      }
      continue;
    }
    if (id === 'selector:vertical') {
      for (const e of topoMap.edges) {
        if (e.semanticId.includes(':edge:vertical-')) {
          selected.set(e.topoId, e);
        }
      }
      continue;
    }
    if (id === 'selector:circle-top') {
      for (const e of topoMap.edges) {
        if (e.semanticId.includes(':edge:circle-top-')) {
          selected.set(e.topoId, e);
        }
      }
      continue;
    }

    const exact = topoMap.edges.find((e) => e.topoId === id || e.semanticId === id);
    if (exact) {
      selected.set(exact.topoId, exact);
      continue;
    }

    // Fallback: shoda sémantické role bez prefixu partId (např. při změně rodičovského prvku)
    const roleSuffix = id.split(':edge:')[1];
    if (roleSuffix) {
      const roleMatch = topoMap.edges.find((e) => e.semanticId.endsWith(`:edge:${roleSuffix}`));
      if (roleMatch) {
        selected.set(roleMatch.topoId, roleMatch);
        continue;
      }
    }

    // Fallback: nejbližší geometrický otisk
    if (ref.fallbackFingerprint && topoMap.edges.length > 0) {
      let best: NamedEdgeEntry | null = null;
      let bestScore = Infinity;
      for (const candidate of topoMap.edges) {
        const score = fingerprintDistance(candidate.fingerprint, ref.fallbackFingerprint);
        if (score < bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      if (best) {
        selected.set(best.topoId, best);
      }
    }
  }

  return Array.from(selected.values());
}

/**
 * Vyřeší seznam TopoRef pro plochy (pro Shell).
 */
export function resolveFaceRefs(
  topoMap: ShapeTopologyMap,
  refs: readonly TopoRef[],
): NamedFaceEntry[] {
  const selected = new Map<string, NamedFaceEntry>();

  for (const ref of refs) {
    const id = ref.entityId;
    if (id === 'selector:top' || id === 'face:top') {
      const match = topoMap.faces.find((f) => f.semanticId.endsWith(':face:top'));
      if (match) selected.set(match.topoId, match);
      continue;
    }
    if (id === 'selector:bottom' || id === 'face:bottom') {
      const match = topoMap.faces.find((f) => f.semanticId.endsWith(':face:bottom'));
      if (match) selected.set(match.topoId, match);
      continue;
    }

    const exact = topoMap.faces.find((f) => f.topoId === id || f.semanticId === id);
    if (exact) {
      selected.set(exact.topoId, exact);
      continue;
    }

    if (ref.fallbackFingerprint && topoMap.faces.length > 0) {
      let best: NamedFaceEntry | null = null;
      let bestScore = Infinity;
      for (const candidate of topoMap.faces) {
        const score = fingerprintDistance(candidate.fingerprint, ref.fallbackFingerprint);
        if (score < bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      if (best) {
        selected.set(best.topoId, best);
      }
    }
  }

  return Array.from(selected.values());
}
