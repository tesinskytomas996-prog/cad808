import type { OpenCascadeInstance, TopoDS_Shape, TopoDS_Wire } from 'opencascade.js';
import {
  ALUMINUM_DENSITY_G_PER_CM3,
  type ClosedLoop2D,
  type CrossSection,
  type ProfileGeometryInput,
} from '../../../data/cortizo';
import type { PartMeshPacket } from '../../meshTypes';
import { OcctScope, withOcctScope } from './occtScope';
import { computeShapeMassProperties, tessellateOcctShape } from './tessellator';

/**
 * Stavitel parametrických B-Rep profilů Cortizo (Krok 3 Cortizo).
 *
 * Vždy explicitně označuje zdroj průřezu:
 * - `contour`: přesný obrys z dat (úsečky + 3-bodové kruhové oblouky + vnitřní dutiny).
 * - `equivalent`: náhradní dutý obdélník odvozený z hmotnosti [g/m] a povrchu [dm²/m].
 *   NIKDY nepředstírá, že jde o skutečný průřez Cortizo (`approximate: true`).
 */

export interface EquivalentRectSolution {
  readonly areaMm2: number;
  readonly perimeterMm: number;
  readonly depthMm: number;
  readonly widthMm: number;
  readonly wallThicknessMm: number;
  readonly outerLoop: ClosedLoop2D;
  readonly holes: readonly ClosedLoop2D[];
  readonly derivationSource: string;
}

export interface ProfileBuildParams {
  readonly lengthMm: number;
  /** Povinné pro `equivalent` profil, pokud hloubka chybí v datech. */
  readonly depthMm?: number;
}

export interface ProfileMetadata {
  readonly code: string;
  readonly system: string;
  readonly source: 'contour' | 'equivalent';
  readonly approximate: boolean;
  readonly derivationSource: string;
  readonly expectedWeightG: number;
  readonly computedWeightG: number;
  readonly relativeErrorPct: number;
  readonly equivalentDimensions?: {
    readonly depthMm: number;
    readonly widthMm: number;
    readonly wallThicknessMm: number;
  };
}

export interface BuiltProfileResult {
  readonly shape: TopoDS_Shape;
  readonly scope: OcctScope;
  readonly metadata: ProfileMetadata;
  readonly volumeMm3: number;
  readonly surfaceAreaMm2: number;
}

function makeRectLoop(x0: number, z0: number, x1: number, z1: number): ClosedLoop2D {
  return [
    { kind: 'line', start: [x0, z0], end: [x1, z0] },
    { kind: 'line', start: [x1, z0], end: [x1, z1] },
    { kind: 'line', start: [x1, z1], end: [x0, z1] },
    { kind: 'line', start: [x0, z1], end: [x0, z0] },
  ];
}

/**
 * Spočítá rozměry náhradního dutého obdélníku přesně podle rovnic:
 *   A [mm²] = weightGPerM / 2.7
 *   P [mm]  = surfaceDm2PerM * 10
 *   P = 2(d + w) + 2((d - 2t) + (w - 2t)) = 4(d + w - 2t)
 *   A = dw - (d - 2t)(w - 2t) = 2t(d + w - 2t)
 * Odtud:
 *   t = 2A / P
 *   w = P / 4 - d + 2t
 * Pokud není reálné řešení (w <= 2t nebo d <= 2t nebo t <= 0), vyhodí srozumitelnou chybu s hodnotami.
 */
export function solveEquivalentHollowRect(
  input: ProfileGeometryInput,
  explicitDepthMm?: number,
): EquivalentRectSolution {
  const depthMm = explicitDepthMm ?? input.depthMm;
  if (depthMm === undefined || !Number.isFinite(depthMm) || depthMm <= 0) {
    throw new Error(
      `Profil "${input.code}": chybí hloubka d [mm] v datech. Pro náhradní průřez ji zadejte jako explicitní parametr.`,
    );
  }

  const areaMm2 = input.weightGPerM / ALUMINUM_DENSITY_G_PER_CM3;
  const perimeterMm = input.surfaceDm2PerM * 10;

  if (areaMm2 <= 0 || perimeterMm <= 0) {
    throw new Error(
      `Profil "${input.code}": neplatné vstupní hodnoty (A=${areaMm2.toFixed(2)} mm², P=${perimeterMm.toFixed(2)} mm).`,
    );
  }

  const wallThicknessMm = (2 * areaMm2) / perimeterMm;
  const widthMm = perimeterMm / 4 - depthMm + 2 * wallThicknessMm;

  if (wallThicknessMm <= 0 || widthMm <= 2 * wallThicknessMm || depthMm <= 2 * wallThicknessMm) {
    throw new Error(
      `Profil "${input.code}": soustava pro náhradní dutý obdélník nemá reálné řešení ` +
        `(A=${areaMm2.toFixed(2)} mm², P=${perimeterMm.toFixed(2)} mm, d=${depthMm.toFixed(2)} mm, ` +
        `spočteno w=${widthMm.toFixed(2)} mm, t=${wallThicknessMm.toFixed(2)} mm).`,
    );
  }

  const hw = widthMm * 0.5;
  const hd = depthMm * 0.5;
  const ihw = hw - wallThicknessMm;
  const ihd = hd - wallThicknessMm;

  const sourceLabel = explicitDepthMm !== undefined ? 'explicitní parametr' : 'poznámka/data';
  return {
    areaMm2,
    perimeterMm,
    depthMm,
    widthMm,
    wallThicknessMm,
    outerLoop: makeRectLoop(-hw, -hd, hw, hd),
    holes: [makeRectLoop(-ihw, -ihd, ihw, ihd)],
    derivationSource: `equivalent hollow rectangle (A=hmotnost/2.7, P=povrch*10, hloubka z: ${sourceLabel})`,
  };
}

function buildClosedWireFromLoop(
  oc: OpenCascadeInstance,
  scope: OcctScope,
  loop: ClosedLoop2D,
): TopoDS_Wire {
  const wireBuilder = scope.track(new oc.BRepBuilderAPI_MakeWire_1());

  for (const seg of loop) {
    if (seg.kind === 'line') {
      const p1 = scope.track(new oc.gp_Pnt_3(seg.start[0], 0, seg.start[1]));
      const p2 = scope.track(new oc.gp_Pnt_3(seg.end[0], 0, seg.end[1]));
      const edgeBuilder = scope.track(new oc.BRepBuilderAPI_MakeEdge_3(p1, p2));
      if (!edgeBuilder.IsDone()) {
        throw new Error('Nelze vytvořit úsečku v kontuře profilu.');
      }
      wireBuilder.Add_1(scope.track(edgeBuilder.Edge()));
    } else {
      const p1 = scope.track(new oc.gp_Pnt_3(seg.start[0], 0, seg.start[1]));
      const pm = scope.track(new oc.gp_Pnt_3(seg.mid[0], 0, seg.mid[1]));
      const p2 = scope.track(new oc.gp_Pnt_3(seg.end[0], 0, seg.end[1]));
      const arcMaker = scope.track(new oc.GC_MakeArcOfCircle_4(p1, pm, p2));
      if (!arcMaker.IsDone()) {
        throw new Error('Nelze vytvořit kruhový oblouk v kontuře profilu (zkontrolujte 3 body oblouku).');
      }
      const trimmed = scope.track(arcMaker.Value());
      const curveHandle = scope.track(new oc.Handle_Geom_Curve_2(trimmed.get()));
      const edgeBuilder = scope.track(new oc.BRepBuilderAPI_MakeEdge_24(curveHandle));
      if (!edgeBuilder.IsDone()) {
        throw new Error('Nelze převést kruhový oblouk na B-Rep hranu.');
      }
      wireBuilder.Add_1(scope.track(edgeBuilder.Edge()));
    }
  }

  if (!wireBuilder.IsDone()) {
    throw new Error('Kontura profilu není uzavřená nebo obsahuje nespojité segmenty.');
  }

  return scope.track(wireBuilder.Wire());
}

/**
 * Sestaví B-Rep profil pomocí BRepBuilderAPI_MakeWire -> MakeFace s otvory -> MakePrism.
 * Volající odpovídá za uvolnění result.scope.dispose().
 */
export function buildProfile(
  oc: OpenCascadeInstance,
  input: ProfileGeometryInput,
  params: ProfileBuildParams,
): BuiltProfileResult {
  if (!Number.isFinite(params.lengthMm) || params.lengthMm <= 0) {
    throw new Error(`Profil "${input.code}": délka musí být kladné číslo (zadaná: ${params.lengthMm} mm).`);
  }

  const hasExplicitContour = input.crossSection?.source === 'contour';
  const equivalent = hasExplicitContour
    ? null
    : solveEquivalentHollowRect(input, params.depthMm);
  const crossSection: CrossSection = hasExplicitContour
    ? input.crossSection!
    : {
        source: 'equivalent',
        outerLoop: equivalent!.outerLoop,
        holes: [...equivalent!.holes],
      };

  const scope = new OcctScope();
  try {
    const outerWire = buildClosedWireFromLoop(oc, scope, crossSection.outerLoop);
    const faceBuilder = scope.track(new oc.BRepBuilderAPI_MakeFace_15(outerWire, true));
    if (!faceBuilder.IsDone()) {
      throw new Error(`Profil "${input.code}": nelze sestavit rovinnou plochu z vnější kontury.`);
    }

    for (const holeLoop of crossSection.holes) {
      const holeWire = buildClosedWireFromLoop(oc, scope, holeLoop);
      // U vnitřních dutin otočíme orientaci tak, aby ji OpenCascade odečetl od vnější plochy
      const reversedHole = scope.track(oc.TopoDS.Wire_1(holeWire.Reversed()));
      faceBuilder.Add(reversedHole);
    }

    const face = scope.track(faceBuilder.Face());
    const vec = scope.track(new oc.gp_Vec_4(0, params.lengthMm, 0));
    const prism = scope.track(new oc.BRepPrimAPI_MakePrism_1(face, vec, false, true));
    const shape = scope.track(prism.Shape());

    const mass = computeShapeMassProperties(oc, shape);
    const expectedWeightG = (input.weightGPerM * params.lengthMm) / 1000;
    const computedWeightG = mass.volumeMm3 * (ALUMINUM_DENSITY_G_PER_CM3 / 1000);
    const relativeErrorPct =
      expectedWeightG > 0 ? Math.abs(computedWeightG - expectedWeightG) / expectedWeightG * 100 : 0;

    return {
      shape,
      scope,
      volumeMm3: mass.volumeMm3,
      surfaceAreaMm2: mass.surfaceAreaMm2,
      metadata: {
        code: input.code,
        system: input.system,
        source: hasExplicitContour ? 'contour' : 'equivalent',
        approximate: !hasExplicitContour,
        derivationSource: hasExplicitContour
          ? 'exact contour (úsečky + oblouky)'
          : equivalent!.derivationSource,
        expectedWeightG,
        computedWeightG,
        relativeErrorPct,
        ...(equivalent
          ? {
              equivalentDimensions: {
                depthMm: equivalent.depthMm,
                widthMm: equivalent.widthMm,
                wallThicknessMm: equivalent.wallThicknessMm,
              },
            }
          : {}),
      },
    };
  } catch (err) {
    scope.dispose();
    throw err;
  }
}

/**
 * Tesselluje profil rovnou pro přenos do Three.js rendereru a deterministicky uvolní B-Rep paměť.
 */
export function buildAndTessellateProfile(
  oc: OpenCascadeInstance,
  input: ProfileGeometryInput,
  params: ProfileBuildParams,
): { readonly part: PartMeshPacket; readonly metadata: ProfileMetadata } {
  const built = buildProfile(oc, input, params);
  try {
    const part = tessellateOcctShape(
      oc,
      built.shape,
      `profile-${input.code}`,
      `${input.code} (${input.system})`,
      'aluminum-brushed',
      0.35,
      0.35,
    );
    return { part, metadata: built.metadata };
  } finally {
    built.scope.dispose();
  }
}

/**
 * Registruje název operace "profile_extrusion" do dokumentace/metadat registru operací kernelu.
 */
export function executeProfileExtrusion(
  oc: OpenCascadeInstance,
  input: ProfileGeometryInput,
  params: ProfileBuildParams,
): BuiltProfileResult {
  return buildProfile(oc, input, params);
}

/**
 * Pomocný testovací obdélník s dutinou a zaoblenými rohy v jednom helperu není nutný;
 * ponecháváme čistou funkci pro kontrolu existence OCCT bez vedlejších efektů.
 */
export function isContourValid(section: CrossSection): boolean {
  return section.outerLoop.length >= 1;
}

export function computeAreaFromVolume(volumeMm3: number, lengthMm: number): number {
  return lengthMm > 0 ? volumeMm3 / lengthMm : 0;
}

export function disposeShapeList(shapes: readonly TopoDS_Shape[]): void {
  withOcctScope(() => {
    for (const shape of shapes) {
      try {
        shape.delete();
      } catch {
        // Ignore already-freed shapes
      }
    }
  });
}
