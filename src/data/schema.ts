import { z } from 'zod';
import { resolveParameters } from './dependencyGraph';
import { evaluateExpression, extractExpressionVariables } from './expressions';
import { isFeatureEnabled } from './featureHistory';
import type {
  CadDocument,
  ResolvedCadDocument,
  ResolvedCadFeature,
  ResolvedVec3,
  ScalarExpr,
  Vec2Expr,
  Vec2Point,
} from './types';

export type {
  BooleanFeature,
  BooleanOperation,
  BoxFeature,
  CadDocument,
  CadFeature,
  ChamferFeature,
  CylinderFeature,
  DocumentId,
  ExtrudeFeature,
  FeatureId,
  FilletFeature,
  GeometricFingerprint,
  MaterialId,
  ParameterDefinition,
  ParameterName,
  ResolvedBooleanFeature,
  ResolvedBoxFeature,
  ResolvedCadDocument,
  ResolvedCadFeature,
  ResolvedChamferFeature,
  ResolvedCylinderFeature,
  ResolvedExtrudeFeature,
  ResolvedFilletFeature,
  ResolvedRevolveFeature,
  ResolvedShellFeature,
  ResolvedSphereFeature,
  ResolvedVec3,
  RevolveFeature,
  ScalarExpr,
  ScalarParamRef,
  SchemaVersion,
  ShellFeature,
  SphereFeature,
  SurfaceOrCurveType,
  TopoEntityId,
  TopoEntityKind,
  TopoRef,
  Units,
  Vec2Expr,
  Vec2Point,
  Vec3Expr,
} from './types';

/**
 * Zod schémata pro JSON dokument parametrického CADu (verze 2).
 * Podporuje bezpečné matematické výrazy bez eval(), detekci cyklických závislostí,
 * zapínání/vypínání prvků historie a operace extrude, revolve, fillet, chamfer, shell.
 * Souřadný systém: pravotočivý Y-up, jednotky: milimetry (mm).
 */

export const SCHEMA_VERSION = 2 as const;

const featureIdPattern = /^[a-zA-Z0-9_-]+$/;
const featureIdSchema = z
  .string()
  .min(1, 'ID prvku nesmí být prázdné')
  .regex(featureIdPattern, 'ID smí obsahovat jen písmena, číslice, - a _');

export const materialIdSchema = z.enum([
  'aluminum-brushed',
  'steel-anodized',
  'steel-machined',
  'brass',
  'polymer-slate',
]);

export const booleanOperationSchema = z.enum(['cut', 'union', 'intersect']);

export const topoEntityKindSchema = z.enum(['face', 'edge', 'vertex']);

export const surfaceOrCurveTypeSchema = z.enum([
  'plane',
  'cylinder',
  'cone',
  'sphere',
  'torus',
  'bspline',
  'line',
  'circle',
  'other',
]);

export const vec3NumberSchema = z.tuple([
  z.number().finite(),
  z.number().finite(),
  z.number().finite(),
]);

export const geometricFingerprintSchema = z.object({
  surfaceOrCurveType: surfaceOrCurveTypeSchema,
  centroid: vec3NumberSchema,
  normalOrDirection: vec3NumberSchema.optional(),
  areaOrLength: z.number().finite().nonnegative(),
  bboxMin: vec3NumberSchema,
  bboxMax: vec3NumberSchema,
  adjacentIds: z.array(z.string().min(1)),
});

export const topoRefSchema = z.object({
  entityId: z.string().min(1),
  expectedKind: topoEntityKindSchema,
  fallbackFingerprint: geometricFingerprintSchema.optional(),
});

export const parameterDefinitionSchema = z
  .object({
    label: z.string().min(1),
    value: z.number().finite(),
    min: z.number().finite(),
    max: z.number().finite(),
    step: z.number().finite().positive().default(1),
    unit: z.literal('mm').default('mm'),
    expression: z.string().min(1).optional(),
  })
  .superRefine((param, ctx) => {
    if (param.min > param.max) {
      ctx.addIssue({
        code: 'custom',
        message: 'min nesmí být větší než max',
        path: ['min'],
      });
    }
    if (!param.expression && (param.value < param.min || param.value > param.max)) {
      ctx.addIssue({
        code: 'custom',
        message: 'hodnota musí být v intervalu [min, max]',
        path: ['value'],
      });
    }
  });

export const scalarParamRefSchema = z.object({
  param: z.string().min(1),
  scale: z.number().finite().default(1),
  offset: z.number().finite().default(0),
});

export const scalarExprSchema = z.union([
  z.number().finite(),
  z.string().min(1),
  scalarParamRefSchema,
]);

export const vec2ExprSchema = z.tuple([scalarExprSchema, scalarExprSchema]);
export const vec3ExprSchema = z.tuple([scalarExprSchema, scalarExprSchema, scalarExprSchema]);

const baseFeatureMetaSchema = z.object({
  id: featureIdSchema,
  name: z.string().min(1),
  enabled: z.boolean().default(true),
});

const baseSolidFeatureSchema = baseFeatureMetaSchema.extend({
  position: vec3ExprSchema.default([0, 0, 0]),
  rotationDeg: vec3NumberSchema.default([0, 0, 0]),
  material: materialIdSchema.default('aluminum-brushed'),
});

export const boxFeatureSchema = baseSolidFeatureSchema.extend({
  kind: z.literal('box'),
  width: scalarExprSchema,
  height: scalarExprSchema,
  depth: scalarExprSchema,
});

export const cylinderFeatureSchema = baseSolidFeatureSchema.extend({
  kind: z.literal('cylinder'),
  radius: scalarExprSchema,
  height: scalarExprSchema,
  radialSegments: z.number().int().min(6).max(96).default(36),
});

export const sphereFeatureSchema = baseSolidFeatureSchema.extend({
  kind: z.literal('sphere'),
  radius: scalarExprSchema,
  widthSegments: z.number().int().min(8).max(96).default(32),
  heightSegments: z.number().int().min(6).max(64).default(24),
});

export const extrudeFeatureSchema = baseSolidFeatureSchema.extend({
  kind: z.literal('extrude'),
  profile: z.array(vec2ExprSchema).min(3, 'Extrude profil musí mít alespoň 3 vrcholy'),
  height: scalarExprSchema,
});

export const revolveFeatureSchema = baseSolidFeatureSchema.extend({
  kind: z.literal('revolve'),
  profile: z.array(vec2ExprSchema).min(3, 'Revolve profil musí mít alespoň 3 vrcholy'),
  angleDeg: scalarExprSchema.default(360),
});

export const booleanFeatureSchema = baseFeatureMetaSchema.extend({
  kind: z.literal('boolean'),
  op: booleanOperationSchema,
  targetId: featureIdSchema,
  toolId: featureIdSchema,
  keepTool: z.boolean().default(false),
  material: materialIdSchema.optional(),
  referenceHint: topoRefSchema.optional(),
});

export const filletFeatureSchema = baseFeatureMetaSchema.extend({
  kind: z.literal('fillet'),
  targetId: featureIdSchema,
  radius: scalarExprSchema,
  edgeRefs: z.array(topoRefSchema).min(1, 'Fillet vyžaduje alespoň jednu referenci na hranu'),
  material: materialIdSchema.optional(),
});

export const chamferFeatureSchema = baseFeatureMetaSchema.extend({
  kind: z.literal('chamfer'),
  targetId: featureIdSchema,
  distance: scalarExprSchema,
  edgeRefs: z.array(topoRefSchema).min(1, 'Chamfer vyžaduje alespoň jednu referenci na hranu'),
  material: materialIdSchema.optional(),
});

export const shellFeatureSchema = baseFeatureMetaSchema.extend({
  kind: z.literal('shell'),
  targetId: featureIdSchema,
  thickness: scalarExprSchema,
  openFaceRefs: z.array(topoRefSchema).min(1, 'Shell vyžaduje alespoň jednu otevřenou plochu'),
  material: materialIdSchema.optional(),
});

export const cadFeatureSchema = z.discriminatedUnion('kind', [
  boxFeatureSchema,
  cylinderFeatureSchema,
  sphereFeatureSchema,
  extrudeFeatureSchema,
  revolveFeatureSchema,
  booleanFeatureSchema,
  filletFeatureSchema,
  chamferFeatureSchema,
  shellFeatureSchema,
]);

export const cadDocumentSchema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION),
    id: z.string().min(1),
    name: z.string().min(1),
    units: z.literal('mm'),
    parameters: z.record(z.string().min(1), parameterDefinitionSchema),
    features: z.array(cadFeatureSchema).min(1, 'Model musí obsahovat alespoň jeden prvek'),
  })
  .superRefine((doc, ctx) => {
    const paramResolution = resolveParameters(doc.parameters);
    if (!paramResolution.ok) {
      for (const issue of paramResolution.errors) {
        ctx.addIssue({
          code: 'custom',
          message: issue.message,
          path: issue.path.split('.'),
        });
      }
    }

    const scope: Readonly<Record<string, number>> = paramResolution.ok
      ? paramResolution.values
      : Object.fromEntries(Object.entries(doc.parameters).map(([k, v]) => [k, v.value]));

    const seenIds = new Set<string>();

    const checkAndEvaluateScalar = (
      expr: ScalarExpr,
      index: number,
      field: string,
      requirePositive: boolean,
    ): void => {
      if (typeof expr === 'number') {
        if (requirePositive && expr <= 0) {
          ctx.addIssue({
            code: 'custom',
            message: `Rozměr "${field}" musí být kladný (hodnota: ${expr.toFixed(2)} mm)`,
            path: ['features', index, field],
          });
        }
        return;
      }

      if (typeof expr === 'string') {
        let vars: string[] = [];
        try {
          vars = extractExpressionVariables(expr);
        } catch (err) {
          ctx.addIssue({
            code: 'custom',
            message: `Chyba výrazu v poli ${field}: ${err instanceof Error ? err.message : 'neplatný výraz'}`,
            path: ['features', index, field],
          });
          return;
        }

        for (const name of vars) {
          if (!Object.prototype.hasOwnProperty.call(doc.parameters, name)) {
            ctx.addIssue({
              code: 'custom',
              message: `Neznámý parametr "${name}" v poli ${field}`,
              path: ['features', index, field],
            });
          }
        }

        if (vars.every((name) => Object.prototype.hasOwnProperty.call(scope, name)) && paramResolution.ok) {
          try {
            const evaluated = evaluateExpression(expr, scope);
            if (requirePositive && evaluated <= 0) {
              ctx.addIssue({
                code: 'custom',
                message: `Rozměr "${field}" musí být kladný (vyhodnoceno: ${evaluated.toFixed(2)} mm)`,
                path: ['features', index, field],
              });
            }
          } catch (err) {
            ctx.addIssue({
              code: 'custom',
              message: `Nelze vyhodnotit výraz v poli ${field}: ${err instanceof Error ? err.message : 'chyba'}`,
              path: ['features', index, field],
            });
          }
        }
        return;
      }

      if (!Object.prototype.hasOwnProperty.call(doc.parameters, expr.param)) {
        ctx.addIssue({
          code: 'custom',
          message: `Neznámý parametr "${expr.param}" v poli ${field}`,
          path: ['features', index, field],
        });
        return;
      }

      const paramVal = scope[expr.param];
      if (paramVal !== undefined && requirePositive) {
        const evaluated = paramVal * expr.scale + expr.offset;
        if (evaluated <= 0) {
          ctx.addIssue({
            code: 'custom',
            message: `Rozměr "${field}" musí být kladný (vyhodnoceno: ${evaluated.toFixed(2)} mm)`,
            path: ['features', index, field],
          });
        }
      }
    };

    const checkProfile = (profile: readonly Vec2Expr[], index: number): void => {
      profile.forEach((pt, ptIdx) => {
        checkAndEvaluateScalar(pt[0], index, `profile.${ptIdx}.0`, false);
        checkAndEvaluateScalar(pt[1], index, `profile.${ptIdx}.1`, false);
      });
    };

    doc.features.forEach((feature, index) => {
      if (seenIds.has(feature.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicitní ID prvku: "${feature.id}"`,
          path: ['features', index, 'id'],
        });
      }

      if (feature.kind === 'boolean') {
        if (feature.targetId === feature.toolId) {
          ctx.addIssue({
            code: 'custom',
            message: 'Booleovská operace nemůže použít stejný prvek jako targetId i toolId',
            path: ['features', index, 'toolId'],
          });
        }
        if (!seenIds.has(feature.targetId)) {
          ctx.addIssue({
            code: 'custom',
            message: `targetId "${feature.targetId}" musí odkazovat na prvek definovaný dříve ve stromu historie`,
            path: ['features', index, 'targetId'],
          });
        }
        if (!seenIds.has(feature.toolId)) {
          ctx.addIssue({
            code: 'custom',
            message: `toolId "${feature.toolId}" musí odkazovat na prvek definovaný dříve ve stromu historie`,
            path: ['features', index, 'toolId'],
          });
        }
      } else if (feature.kind === 'fillet' || feature.kind === 'chamfer' || feature.kind === 'shell') {
        if (!seenIds.has(feature.targetId)) {
          ctx.addIssue({
            code: 'custom',
            message: `targetId "${feature.targetId}" musí odkazovat na prvek definovaný dříve ve stromu historie`,
            path: ['features', index, 'targetId'],
          });
        }
        if (feature.kind === 'fillet') {
          checkAndEvaluateScalar(feature.radius, index, 'radius', true);
        } else if (feature.kind === 'chamfer') {
          checkAndEvaluateScalar(feature.distance, index, 'distance', true);
        } else {
          checkAndEvaluateScalar(feature.thickness, index, 'thickness', true);
        }
      } else {
        feature.position.forEach((coord, axis) => {
          checkAndEvaluateScalar(coord, index, `position.${axis}`, false);
        });

        if (feature.kind === 'box') {
          checkAndEvaluateScalar(feature.width, index, 'width', true);
          checkAndEvaluateScalar(feature.height, index, 'height', true);
          checkAndEvaluateScalar(feature.depth, index, 'depth', true);
        } else if (feature.kind === 'cylinder') {
          checkAndEvaluateScalar(feature.radius, index, 'radius', true);
          checkAndEvaluateScalar(feature.height, index, 'height', true);
        } else if (feature.kind === 'sphere') {
          checkAndEvaluateScalar(feature.radius, index, 'radius', true);
        } else if (feature.kind === 'extrude') {
          checkProfile(feature.profile, index);
          checkAndEvaluateScalar(feature.height, index, 'height', true);
        } else if (feature.kind === 'revolve') {
          checkProfile(feature.profile, index);
          checkAndEvaluateScalar(feature.angleDeg, index, 'angleDeg', true);
        }
      }

      seenIds.add(feature.id);
    });
  });

export function resolveScalarExpr(
  expr: ScalarExpr,
  scope: Readonly<Record<string, number>>,
): number {
  if (typeof expr === 'number') {
    return expr;
  }
  if (typeof expr === 'string') {
    return evaluateExpression(expr, scope);
  }
  const value = scope[expr.param];
  if (value === undefined) {
    throw new Error(`Chybějící parametr "${expr.param}" při vyhodnocování výrazu.`);
  }
  return value * expr.scale + expr.offset;
}

function resolveProfile(
  profile: readonly Vec2Expr[],
  scope: Readonly<Record<string, number>>,
): Vec2Point[] {
  return profile.map((pt) => [resolveScalarExpr(pt[0], scope), resolveScalarExpr(pt[1], scope)]);
}

export function resolveCadDocument(doc: CadDocument, revision: number): ResolvedCadDocument {
  const paramResult = resolveParameters(doc.parameters);
  if (!paramResult.ok) {
    const first = paramResult.errors[0]?.message ?? 'Chyba vyhodnocení parametrů';
    throw new Error(first);
  }

  const scope = paramResult.values;

  const features: ResolvedCadFeature[] = doc.features.map((feature) => {
    const enabled = isFeatureEnabled(feature);

    if (feature.kind === 'boolean') {
      return {
        kind: 'boolean',
        id: feature.id,
        name: feature.name,
        enabled,
        op: feature.op,
        targetId: feature.targetId,
        toolId: feature.toolId,
        keepTool: feature.keepTool,
        material: feature.material,
        referenceHint: feature.referenceHint,
      };
    }

    if (feature.kind === 'fillet') {
      return {
        kind: 'fillet',
        id: feature.id,
        name: feature.name,
        enabled,
        targetId: feature.targetId,
        radius: resolveScalarExpr(feature.radius, scope),
        edgeRefs: feature.edgeRefs,
        material: feature.material,
      };
    }

    if (feature.kind === 'chamfer') {
      return {
        kind: 'chamfer',
        id: feature.id,
        name: feature.name,
        enabled,
        targetId: feature.targetId,
        distance: resolveScalarExpr(feature.distance, scope),
        edgeRefs: feature.edgeRefs,
        material: feature.material,
      };
    }

    if (feature.kind === 'shell') {
      return {
        kind: 'shell',
        id: feature.id,
        name: feature.name,
        enabled,
        targetId: feature.targetId,
        thickness: resolveScalarExpr(feature.thickness, scope),
        openFaceRefs: feature.openFaceRefs,
        material: feature.material,
      };
    }

    const position: ResolvedVec3 = [
      resolveScalarExpr(feature.position[0], scope),
      resolveScalarExpr(feature.position[1], scope),
      resolveScalarExpr(feature.position[2], scope),
    ];

    if (feature.kind === 'box') {
      return {
        kind: 'box',
        id: feature.id,
        name: feature.name,
        enabled,
        position,
        rotationDeg: feature.rotationDeg,
        material: feature.material,
        width: resolveScalarExpr(feature.width, scope),
        height: resolveScalarExpr(feature.height, scope),
        depth: resolveScalarExpr(feature.depth, scope),
      };
    }

    if (feature.kind === 'cylinder') {
      return {
        kind: 'cylinder',
        id: feature.id,
        name: feature.name,
        enabled,
        position,
        rotationDeg: feature.rotationDeg,
        material: feature.material,
        radius: resolveScalarExpr(feature.radius, scope),
        height: resolveScalarExpr(feature.height, scope),
        radialSegments: feature.radialSegments,
      };
    }

    if (feature.kind === 'sphere') {
      return {
        kind: 'sphere',
        id: feature.id,
        name: feature.name,
        enabled,
        position,
        rotationDeg: feature.rotationDeg,
        material: feature.material,
        radius: resolveScalarExpr(feature.radius, scope),
        widthSegments: feature.widthSegments,
        heightSegments: feature.heightSegments,
      };
    }

    if (feature.kind === 'extrude') {
      return {
        kind: 'extrude',
        id: feature.id,
        name: feature.name,
        enabled,
        position,
        rotationDeg: feature.rotationDeg,
        material: feature.material,
        profile: resolveProfile(feature.profile, scope),
        height: resolveScalarExpr(feature.height, scope),
      };
    }

    return {
      kind: 'revolve',
      id: feature.id,
      name: feature.name,
      enabled,
      position,
      rotationDeg: feature.rotationDeg,
      material: feature.material,
      profile: resolveProfile(feature.profile, scope),
      angleDeg: resolveScalarExpr(feature.angleDeg, scope),
    };
  });

  return {
    id: doc.id,
    name: doc.name,
    units: doc.units,
    revision,
    features,
  };
}

/**
 * Vrátí ID výsledných aktivních těles po vyhodnocení historie operací.
 */
export function getActiveOutputFeatureIds(doc: CadDocument): string[] {
  const consumed = new Set<string>();
  const activeIds = new Set<string>();

  for (const feature of doc.features) {
    if (!isFeatureEnabled(feature)) {
      continue;
    }
    if (feature.kind === 'boolean') {
      if (activeIds.has(feature.targetId) && activeIds.has(feature.toolId)) {
        consumed.add(feature.targetId);
        if (!feature.keepTool) {
          consumed.add(feature.toolId);
        }
        activeIds.add(feature.id);
      }
    } else if (feature.kind === 'fillet' || feature.kind === 'chamfer' || feature.kind === 'shell') {
      if (activeIds.has(feature.targetId)) {
        consumed.add(feature.targetId);
        activeIds.add(feature.id);
      }
    } else {
      activeIds.add(feature.id);
    }
  }

  return doc.features
    .filter((feature) => activeIds.has(feature.id) && !consumed.has(feature.id))
    .map((feature) => feature.id);
}

/** Typy přímo odvozené ze Zod schémat přes `z.infer`. */
export type InferredMaterialId = z.infer<typeof materialIdSchema>;
export type InferredParameterDefinition = z.infer<typeof parameterDefinitionSchema>;
export type InferredCadFeature = z.infer<typeof cadFeatureSchema>;
export type InferredCadDocument = z.infer<typeof cadDocumentSchema>;

