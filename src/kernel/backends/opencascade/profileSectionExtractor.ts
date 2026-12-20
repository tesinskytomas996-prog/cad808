import type { OpenCascadeInstance, TopoDS_Edge, TopoDS_Shape } from 'opencascade.js';
import type {
  ClosedLoop2D,
  ContourSegment2D,
  CrossSection,
  Point2D,
} from '../../../data/cortizo/schema';
import {
  computeSectionPropertiesFromCrossSection,
  computeSourceHash,
  type ProfileSectionProperties,
  type ProfileSourceProvenance,
} from '../../../data/adapters/profileSource';
import { withOcctScope } from './occtScope';

/**
 * Extrakce 2D průřezu vysunutého profilu z B-Rep těles (STEP / IGES) přes OpenCascade.js (KROK 11).
 *
 * Pravidla:
 * - Veškeré alokované C++ objekty jsou uvolněny v LIFO pořadí přes `withOcctScope`.
 * - Detekuje osu vysunutí z dominantního rozměru obálkového kvádru (nebo zadané osy).
 * - Ověří konstantní průřez dvěma rovnoběžnými řezy (25 % a 75 % délky) přes `BRepAlgoAPI_Section_5`
 *   a porovná plochu řezu × délka oproti skutečnému B-Rep objemu.
 * - Pokud těleso není vysunutý profil, vrátí jasnou českou chybu.
 */

export interface NativeProfileSectionResult {
  readonly ok: boolean;
  readonly extrusionAxis?: 'X' | 'Y' | 'Z';
  readonly extrusionLengthMm?: number;
  readonly solidVolumeMm3?: number;
  readonly crossSection?: CrossSection;
  readonly sectionProps?: ProfileSectionProperties;
  readonly provenance?: ProfileSourceProvenance;
  readonly error?: string;
}

function safeUnlink(oc: OpenCascadeInstance, path: string): void {
  try {
    oc.FS.unlink(path);
  } catch {
    // Soubor nemusí existovat po chybě
  }
}

function projectTo2D(x: number, y: number, z: number, axis: 'X' | 'Y' | 'Z'): Point2D {
  if (axis === 'X') return [y, z];
  if (axis === 'Y') return [x, z];
  return [x, y];
}

function signedPolygonArea(pts: readonly Point2D[]): number {
  let sum = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const [x0, y0] = pts[i]!;
    const [x1, y1] = pts[(i + 1) % pts.length]!;
    sum += x0 * y1 - x1 * y0;
  }
  return sum * 0.5;
}

function pointsClose(a: Point2D, b: Point2D, tol = 1e-2): boolean {
  return Math.hypot(a[0] - b[0], a[1] - b[1]) <= tol;
}

function stitchEdgesIntoLoops(
  rawSegments: ReadonlyArray<{ readonly start: Point2D; readonly end: Point2D }>,
  tol = 1e-2,
): ClosedLoop2D[] {
  const remaining = rawSegments.filter((s) => !pointsClose(s.start, s.end, 1e-5));
  const loops: ClosedLoop2D[] = [];

  while (remaining.length > 0) {
    const first = remaining.shift()!;
    const chain: Point2D[] = [first.start, first.end];
    let guard = 0;
    while (!pointsClose(chain[0]!, chain[chain.length - 1]!, tol) && guard < 2000) {
      guard += 1;
      const tail = chain[chain.length - 1]!;
      const idx = remaining.findIndex(
        (s) => pointsClose(s.start, tail, tol) || pointsClose(s.end, tail, tol),
      );
      if (idx < 0) break;
      const next = remaining.splice(idx, 1)[0]!;
      if (pointsClose(next.start, tail, tol)) {
        chain.push(next.end);
      } else {
        chain.push(next.start);
      }
    }

    if (chain.length >= 4 && pointsClose(chain[0]!, chain[chain.length - 1]!, tol)) {
      chain.pop();
      const segs: ContourSegment2D[] = chain.map((pt, i) => ({
        kind: 'line',
        start: pt,
        end: chain[(i + 1) % chain.length]!,
      }));
      loops.push(segs);
    }
  }
  return loops;
}

function sliceShapeToLoops(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  axis: 'X' | 'Y' | 'Z',
  coord: number,
): ClosedLoop2D[] {
  return withOcctScope((scope) => {
    const origin =
      axis === 'X'
        ? scope.track(new oc.gp_Pnt_3(coord, 0, 0))
        : axis === 'Y'
          ? scope.track(new oc.gp_Pnt_3(0, coord, 0))
          : scope.track(new oc.gp_Pnt_3(0, 0, coord));
    const normal =
      axis === 'X'
        ? scope.track(new oc.gp_Dir_4(1, 0, 0))
        : axis === 'Y'
          ? scope.track(new oc.gp_Dir_4(0, 1, 0))
          : scope.track(new oc.gp_Dir_4(0, 0, 1));
    const plane = scope.track(new oc.gp_Pln_3(origin, normal));
    const sec = scope.track(new oc.BRepAlgoAPI_Section_5(shape, plane, true));
    const sectionShape = scope.track(sec.Shape());

    const rawSegments: Array<{ readonly start: Point2D; readonly end: Point2D }> = [];
    const exp = scope.track(
      new oc.TopExp_Explorer_2(
        sectionShape,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE as never,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE as never,
      ),
    );

    while (exp.More()) {
      const edge = scope.track(oc.TopoDS.Edge_1(exp.Current())) as TopoDS_Edge;
      const adaptor = scope.track(new oc.BRepAdaptor_Curve_2(edge));
      const firstU = adaptor.FirstParameter();
      const lastU = adaptor.LastParameter();
      const curveType = adaptor.GetType();
      const isLine = curveType === (oc.GeomAbs_CurveType.GeomAbs_Line as never);
      const steps = isLine ? 1 : 24;

      let prev: Point2D | null = null;
      for (let i = 0; i <= steps; i += 1) {
        const u = firstU + ((lastU - firstU) * i) / steps;
        const p = scope.track(adaptor.Value(u));
        const p2 = projectTo2D(p.X(), p.Y(), p.Z(), axis);
        if (prev) {
          rawSegments.push({ start: prev, end: p2 });
        }
        prev = p2;
      }
      exp.Next();
    }

    return stitchEdgesIntoLoops(rawSegments);
  });
}

function loopsToCrossSection(loops: readonly ClosedLoop2D[]): {
  readonly crossSection: CrossSection;
  readonly netAreaMm2: number;
} | null {
  if (loops.length === 0) return null;
  const measured = loops.map((loop) => {
    const pts = loop.map((s) => s.start);
    const signed = signedPolygonArea(pts);
    return { loop, signed, abs: Math.abs(signed) };
  });
  measured.sort((a, b) => b.abs - a.abs);

  const outerRaw = measured[0]!;
  if (outerRaw.abs < 1e-3) return null;

  const normalizeLoop = (loop: ClosedLoop2D, wantCcw: boolean): ClosedLoop2D => {
    const pts = loop.map((s) => s.start);
    const area = signedPolygonArea(pts);
    if ((wantCcw && area >= 0) || (!wantCcw && area <= 0)) {
      return loop;
    }
    return [...loop].reverse().map((s) =>
      s.kind === 'line'
        ? { kind: 'line', start: s.end, end: s.start }
        : { kind: 'arc', start: s.end, mid: s.mid, end: s.start },
    );
  };

  const outerLoop = normalizeLoop(outerRaw.loop, true);
  const holes = measured
    .slice(1)
    .filter((m) => m.abs >= 1e-3)
    .map((m) => normalizeLoop(m.loop, false));

  const netAreaMm2 =
    outerRaw.abs - measured.slice(1).reduce((sum, m) => sum + (m.abs >= 1e-3 ? m.abs : 0), 0);

  return {
    crossSection: {
      source: 'contour',
      outerLoop,
      holes,
    },
    netAreaMm2,
  };
}

/**
 * Z obecného B-Rep tělesa najde osu vysunutí, ověří konstantní průřez a vrátí `CrossSection`.
 */
export function extractProfileSectionFromShape(
  oc: OpenCascadeInstance,
  shape: TopoDS_Shape,
  sourceKind: 'step' | 'iges',
  sourceName: string,
  sourceHash: string,
  preferredAxis?: 'X' | 'Y' | 'Z',
): NativeProfileSectionResult {
  return withOcctScope((scope) => {
    const box = scope.track(new oc.Bnd_Box_1());
    oc.BRepBndLib.Add(shape, box, false);
    const minP = scope.track(box.CornerMin());
    const maxP = scope.track(box.CornerMax());

    const extents = {
      X: maxP.X() - minP.X(),
      Y: maxP.Y() - minP.Y(),
      Z: maxP.Z() - minP.Z(),
    };
    const mins = { X: minP.X(), Y: minP.Y(), Z: minP.Z() };

    const axis: 'X' | 'Y' | 'Z' =
      preferredAxis ??
      (extents.X >= extents.Y && extents.X >= extents.Z
        ? 'X'
        : extents.Y >= extents.Z
          ? 'Y'
          : 'Z');
    const lengthMm = extents[axis];
    if (lengthMm <= 1e-3) {
      return { ok: false, error: 'Těleso má nulovou délku podél osy vysunutí.' };
    }

    const vProps = scope.track(new oc.GProp_GProps_1());
    oc.BRepGProp.VolumeProperties_1(shape, vProps, false, false, false);
    const volumeMm3 = Math.abs(vProps.Mass());

    const loopsA = sliceShapeToLoops(oc, shape, axis, mins[axis] + lengthMm * 0.25);
    const loopsB = sliceShapeToLoops(oc, shape, axis, mins[axis] + lengthMm * 0.75);
    const secA = loopsToCrossSection(loopsA);
    const secB = loopsToCrossSection(loopsB);

    if (!secA || !secB) {
      return {
        ok: false,
        error: 'Nepodařilo se získat uzavřený 2D průřez z tělesa (pravděpodobně nejde o vysunutý profil).',
      };
    }

    const sliceDiffPct =
      Math.abs(secA.netAreaMm2 - secB.netAreaMm2) / Math.max(secA.netAreaMm2, 1e-6) * 100;
    const expectedVol = secA.netAreaMm2 * lengthMm;
    const volDiffPct = Math.abs(expectedVol - volumeMm3) / Math.max(volumeMm3, 1e-6) * 100;

    if (sliceDiffPct > 2.0 || volDiffPct > 5.0) {
      return {
        ok: false,
        error: `Těleso není konstantní vysunutý profil (rozdíl řezů ${sliceDiffPct.toFixed(2)} %, odchylka objemu ${volDiffPct.toFixed(2)} %).`,
      };
    }

    const sectionProps = computeSectionPropertiesFromCrossSection(secA.crossSection);
    return {
      ok: true,
      extrusionAxis: axis,
      extrusionLengthMm: lengthMm,
      solidVolumeMm3: volumeMm3,
      crossSection: secA.crossSection,
      sectionProps,
      provenance: {
        sourceKind,
        sourceName,
        sourceHash,
        importedAtIso: new Date().toISOString(),
        unitsDetected: 'mm',
      },
    };
  });
}

export function extractProfileSectionFromStep(
  oc: OpenCascadeInstance,
  stepContent: string,
  sourceName = 'profile.step',
  preferredAxis?: 'X' | 'Y' | 'Z',
): NativeProfileSectionResult {
  const hash = computeSourceHash(stepContent);
  const tmpPath = `/tmp_prof_${Date.now()}_${Math.random().toString(16).slice(2)}.step`;
  return withOcctScope((scope) => {
    try {
      oc.FS.writeFile(tmpPath, stepContent);
      const reader = scope.track(new oc.STEPControl_Reader_1());
      const status = reader.ReadFile(tmpPath);
      if (status !== (oc.IFSelect_ReturnStatus.IFSelect_RetDone as never)) {
        return { ok: false, error: `Chyba při čtení STEP souboru "${sourceName}".` };
      }
      const progress = scope.track(new oc.Message_ProgressRange_1());
      const roots = reader.TransferRoots(progress);
      if (roots <= 0) {
        return { ok: false, error: `STEP soubor "${sourceName}" neobsahuje B-Rep geometrii.` };
      }
      const shape = scope.track(reader.OneShape());
      return extractProfileSectionFromShape(oc, shape, 'step', sourceName, hash, preferredAxis);
    } finally {
      safeUnlink(oc, tmpPath);
    }
  });
}

export function extractProfileSectionFromIges(
  oc: OpenCascadeInstance,
  igesContent: string,
  sourceName = 'profile.iges',
  preferredAxis?: 'X' | 'Y' | 'Z',
): NativeProfileSectionResult {
  const hash = computeSourceHash(igesContent);
  const tmpPath = `/tmp_prof_${Date.now()}_${Math.random().toString(16).slice(2)}.iges`;
  return withOcctScope((scope) => {
    try {
      oc.FS.writeFile(tmpPath, igesContent);
      const reader = scope.track(new oc.IGESControl_Reader_1());
      const status = reader.ReadFile(tmpPath);
      if (status !== (oc.IFSelect_ReturnStatus.IFSelect_RetDone as never)) {
        return { ok: false, error: `Chyba při čtení IGES souboru "${sourceName}".` };
      }
      const progress = scope.track(new oc.Message_ProgressRange_1());
      const roots = reader.TransferRoots(progress);
      if (roots <= 0) {
        return { ok: false, error: `IGES soubor "${sourceName}" neobsahuje B-Rep geometrii.` };
      }
      const shape = scope.track(reader.OneShape());
      return extractProfileSectionFromShape(oc, shape, 'iges', sourceName, hash, preferredAxis);
    } finally {
      safeUnlink(oc, tmpPath);
    }
  });
}
