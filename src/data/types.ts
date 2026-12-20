/**
 * Sdílené čisté typy parametrického CAD dokumentu a topologických referencí.
 * Nezávisí na Zod, Three.js ani OpenCascade.js.
 */

export type SchemaVersion = 2;
export type Units = 'mm';
export type DocumentId = string;
export type FeatureId = string;
export type ParameterName = string;

export type MaterialId =
  | 'aluminum-brushed'
  | 'steel-anodized'
  | 'steel-machined'
  | 'brass'
  | 'polymer-slate';

export type BooleanOperation = 'cut' | 'union' | 'intersect';

export type TopoEntityKind = 'face' | 'edge' | 'vertex';
export type TopoEntityId = string;

export type SurfaceOrCurveType =
  | 'plane'
  | 'cylinder'
  | 'cone'
  | 'sphere'
  | 'torus'
  | 'bspline'
  | 'line'
  | 'circle'
  | 'other';

export type ResolvedVec3 = readonly [number, number, number];
export type Vec2Point = readonly [number, number];

export interface GeometricFingerprint {
  readonly surfaceOrCurveType: SurfaceOrCurveType;
  readonly centroid: ResolvedVec3;
  readonly normalOrDirection?: ResolvedVec3;
  readonly areaOrLength: number;
  readonly bboxMin: ResolvedVec3;
  readonly bboxMax: ResolvedVec3;
  readonly adjacentIds: readonly TopoEntityId[];
}

export interface TopoRef {
  readonly entityId: TopoEntityId;
  readonly expectedKind: TopoEntityKind;
  readonly fallbackFingerprint?: GeometricFingerprint;
}

export interface ParameterDefinition {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit: Units;
  readonly expression?: string;
}

export interface ScalarParamRef {
  readonly param: ParameterName;
  readonly scale: number;
  readonly offset: number;
}

export type ScalarExpr = number | string | ScalarParamRef;
export type Vec3Expr = readonly [ScalarExpr, ScalarExpr, ScalarExpr];
export type Vec2Expr = readonly [ScalarExpr, ScalarExpr];

interface BaseFeatureMeta {
  readonly id: FeatureId;
  readonly name: string;
  /** Zapnutí/vypnutí prvku ve stromu historie (výchozí: true). */
  readonly enabled?: boolean;
}

interface BaseSolidFeature extends BaseFeatureMeta {
  readonly position: Vec3Expr;
  readonly rotationDeg: ResolvedVec3;
  readonly material: MaterialId;
}

export interface BoxFeature extends BaseSolidFeature {
  readonly kind: 'box';
  readonly width: ScalarExpr;
  readonly height: ScalarExpr;
  readonly depth: ScalarExpr;
}

export interface CylinderFeature extends BaseSolidFeature {
  readonly kind: 'cylinder';
  readonly radius: ScalarExpr;
  readonly height: ScalarExpr;
  readonly radialSegments: number;
}

export interface SphereFeature extends BaseSolidFeature {
  readonly kind: 'sphere';
  readonly radius: ScalarExpr;
  readonly widthSegments: number;
  readonly heightSegments: number;
}

export interface ExtrudeFeature extends BaseSolidFeature {
  readonly kind: 'extrude';
  /** Uzavřený 2D profil v rovině XZ (mm nebo výrazy). */
  readonly profile: readonly Vec2Expr[];
  readonly height: ScalarExpr;
}

export interface RevolveFeature extends BaseSolidFeature {
  readonly kind: 'revolve';
  /** Uzavřený 2D profil v rovině XY kolem osy Y: [poloměr, y]. */
  readonly profile: readonly Vec2Expr[];
  readonly angleDeg: ScalarExpr;
}

export interface BooleanFeature extends BaseFeatureMeta {
  readonly kind: 'boolean';
  readonly op: BooleanOperation;
  readonly targetId: FeatureId;
  readonly toolId: FeatureId;
  readonly keepTool: boolean;
  readonly material?: MaterialId;
  readonly referenceHint?: TopoRef;
}

export interface FilletFeature extends BaseFeatureMeta {
  readonly kind: 'fillet';
  readonly targetId: FeatureId;
  readonly radius: ScalarExpr;
  readonly edgeRefs: readonly TopoRef[];
  readonly material?: MaterialId;
}

export interface ChamferFeature extends BaseFeatureMeta {
  readonly kind: 'chamfer';
  readonly targetId: FeatureId;
  readonly distance: ScalarExpr;
  readonly edgeRefs: readonly TopoRef[];
  readonly material?: MaterialId;
}

export interface ShellFeature extends BaseFeatureMeta {
  readonly kind: 'shell';
  readonly targetId: FeatureId;
  readonly thickness: ScalarExpr;
  readonly openFaceRefs: readonly TopoRef[];
  readonly material?: MaterialId;
}

export type CadFeature =
  | BoxFeature
  | CylinderFeature
  | SphereFeature
  | ExtrudeFeature
  | RevolveFeature
  | BooleanFeature
  | FilletFeature
  | ChamferFeature
  | ShellFeature;

export interface CadDocument {
  readonly schemaVersion: SchemaVersion;
  readonly id: DocumentId;
  readonly name: string;
  readonly units: Units;
  readonly parameters: Readonly<Record<ParameterName, ParameterDefinition>>;
  readonly features: readonly CadFeature[];
}

interface BaseResolvedFeatureMeta {
  readonly id: FeatureId;
  readonly name: string;
  readonly enabled: boolean;
}

interface BaseResolvedSolidFeature extends BaseResolvedFeatureMeta {
  readonly position: ResolvedVec3;
  readonly rotationDeg: ResolvedVec3;
  readonly material: MaterialId;
}

export interface ResolvedBoxFeature extends BaseResolvedSolidFeature {
  readonly kind: 'box';
  readonly width: number;
  readonly height: number;
  readonly depth: number;
}

export interface ResolvedCylinderFeature extends BaseResolvedSolidFeature {
  readonly kind: 'cylinder';
  readonly radius: number;
  readonly height: number;
  readonly radialSegments: number;
}

export interface ResolvedSphereFeature extends BaseResolvedSolidFeature {
  readonly kind: 'sphere';
  readonly radius: number;
  readonly widthSegments: number;
  readonly heightSegments: number;
}

export interface ResolvedExtrudeFeature extends BaseResolvedSolidFeature {
  readonly kind: 'extrude';
  readonly profile: readonly Vec2Point[];
  readonly height: number;
}

export interface ResolvedRevolveFeature extends BaseResolvedSolidFeature {
  readonly kind: 'revolve';
  readonly profile: readonly Vec2Point[];
  readonly angleDeg: number;
}

export interface ResolvedBooleanFeature extends BaseResolvedFeatureMeta {
  readonly kind: 'boolean';
  readonly op: BooleanOperation;
  readonly targetId: FeatureId;
  readonly toolId: FeatureId;
  readonly keepTool: boolean;
  readonly material?: MaterialId;
  readonly referenceHint?: TopoRef;
}

export interface ResolvedFilletFeature extends BaseResolvedFeatureMeta {
  readonly kind: 'fillet';
  readonly targetId: FeatureId;
  readonly radius: number;
  readonly edgeRefs: readonly TopoRef[];
  readonly material?: MaterialId;
}

export interface ResolvedChamferFeature extends BaseResolvedFeatureMeta {
  readonly kind: 'chamfer';
  readonly targetId: FeatureId;
  readonly distance: number;
  readonly edgeRefs: readonly TopoRef[];
  readonly material?: MaterialId;
}

export interface ResolvedShellFeature extends BaseResolvedFeatureMeta {
  readonly kind: 'shell';
  readonly targetId: FeatureId;
  readonly thickness: number;
  readonly openFaceRefs: readonly TopoRef[];
  readonly material?: MaterialId;
}

export type ResolvedCadFeature =
  | ResolvedBoxFeature
  | ResolvedCylinderFeature
  | ResolvedSphereFeature
  | ResolvedExtrudeFeature
  | ResolvedRevolveFeature
  | ResolvedBooleanFeature
  | ResolvedFilletFeature
  | ResolvedChamferFeature
  | ResolvedShellFeature;

export interface ResolvedCadDocument {
  readonly id: DocumentId;
  readonly name: string;
  readonly units: Units;
  readonly revision: number;
  readonly features: readonly ResolvedCadFeature[];
}
